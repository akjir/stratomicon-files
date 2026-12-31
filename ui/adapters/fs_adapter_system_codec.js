// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure validation, normalization, and batch-outcome codec helpers for Stratomicon's
 * desktop `context.systemFs` adapter.
 */

import { boundOpenSiblingPaths } from "../domain/file_browser_formatters.js";
import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    measureUtf8ByteLength,
    stripControlCharacters,
    TRAILING_DOTS_AND_SPACES_PATTERN,
    WINDOWS_DRIVE_PATTERN,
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
import {
    appendBatchOutcome,
    createCodedError,
    normalizeConflictPolicy,
    normalizeTransferErrorCode,
    sanitizeJobId,
} from "./fs_adapter_outcome_helpers.js";

const LEADING_DOTS_PATTERN = /^\.+/;
const MAX_APP_ID_LENGTH = 512;
const MAX_LABEL_LENGTH = 128;
const MAX_PERMISSIONS_LENGTH = 64;
const MAX_RAW_OPEN_SIBLINGS = 20_000;
const MAX_SYSTEM_PATH_BYTES = 4096;
const MAX_TRASH_ID_LENGTH = 4096;
const MAX_TRASH_RESTORE_BATCH = 2000;
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;

/**
 * Filters and sanitizes host `SystemAppInfo[]` entries returned by `listOpenWithApps`,
 * stripping control/BiDi characters from both `id` and `name` and rejecting empty sanitized IDs.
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
        const cleanId = stripControlCharacters(app.id, MAX_APP_ID_LENGTH).trim();
        if (cleanId.length === 0) {
            continue;
        }
        const rawName = typeof app.name === "string" ? app.name : cleanId;
        const cleanName = stripControlCharacters(rawName, MAX_LABEL_LENGTH).trim();
        apps.push({
            id: cleanId,
            isDefault: Boolean(app.isDefault),
            name: cleanName || cleanId,
        });
    }
    return apps;
}

/**
 * Normalizes an arbitrary host array of `SystemFsEntry` items, skipping malformed records.
 * When `parentContext` supplies an already-validated `{ parentPath, separator }`, direct children
 * validate only their leaf segment and total UTF-8 byte bound before falling back to full path checks.
 * @param {unknown} rawEntries Candidate raw entries list.
 * @param {{ parentPath?: string, separator?: "/" | "\\" } | null} [parentContext] Optional validated listing parent context.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
export function normalizeSystemEntries(rawEntries, parentContext = null) {
    if (!Array.isArray(rawEntries)) {
        return [];
    }
    const validatedParent = prepareValidatedParentContext(parentContext);
    const entries = [];
    for (const item of rawEntries) {
        const normalized = normalizeSystemEntry(item, validatedParent);
        if (normalized !== null) {
            entries.push(normalized);
        }
    }
    return entries;
}

/**
 * Normalizes a host `SystemFsEntry` into a validated `ExplorerEntry` or `null`.
 * @param {SystemFsEntry | null | undefined} raw Raw host entry.
 * @param {{ isWindowsParent: boolean, parentUtf8Bytes: number, prefix: string } | null} [validatedParent] Pre-validated parent context.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
export function normalizeSystemEntry(raw, validatedParent = null) {
    if (!raw || typeof raw !== "object" || typeof raw.path !== "string") {
        return null;
    }
    const fastLeaf = validatedParent !== null ? validateDirectChildLeaf(raw.path, validatedParent) : null;
    if (fastLeaf === false) {
        return null;
    }
    if (fastLeaf === null && (isTildeShorthand(raw.path) || !isSafeSystemPath(raw.path))) {
        return null;
    }
    let name = "";
    if (typeof raw.name === "string" && raw.name.length > 0) {
        if (typeof fastLeaf === "string" && raw.name === fastLeaf && fastLeaf.trim() === fastLeaf) {
            name = fastLeaf;
        } else {
            name = stripControlCharacters(raw.name).trim();
        }
    }
    if (name.length === 0) {
        name =
            typeof fastLeaf === "string"
                ? fastLeaf.trim() || fastLeaf
                : extractBasename(raw.path) || raw.path;
    }
    const isDir = Boolean(raw.isDir);
    let extension = "";
    if (!isDir) {
        const rawExtension =
            typeof raw.extension === "string" && raw.extension.length > 0
                ? stripControlCharacters(raw.extension).trim().replace(LEADING_DOTS_PATTERN, "").toLowerCase()
                : "";
        extension = rawExtension || extractLowercaseExtension(name);
    }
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
 * @param {{ activeVaultPath?: string, homePath?: string, separator?: "/" | "\\" } | null} [options] Path context.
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
 * Classifies host `SystemFsBatchOutcome[]` arrays into succeeded, skipped, and failed buckets,
 * validating every `destinationPath` (`isSafeSystemPath && !isTildeShorthand`, coercing unsafe
 * values to `null`). Synthesizes `"ok"` outcomes only when `rawOutcomes` is `undefined` or `null`.
 * @param {unknown} rawOutcomes Raw host transfer response.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Submitted source entries.
 * @param {string} targetDir Target directory path.
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {import("./fs_adapter.js").TransferBatchResult}
 */
export function normalizeTransferOutcomes(rawOutcomes, entries, targetDir, separator) {
    if (rawOutcomes === undefined || rawOutcomes === null) {
        const synthesized = entries.map((entry) => ({
            destinationPath: resolveSynthesizedDestinationPath(entry, targetDir, separator),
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
        const destinationPath =
            typeof raw.destinationPath === "string" &&
            !isTildeShorthand(raw.destinationPath) &&
            isSafeSystemPath(raw.destinationPath)
                ? raw.destinationPath
                : null;
        const item = {
            destinationPath,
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
        throw createCodedError("Enter a valid archive filename.", "invalid_path");
    }
    const hasExplicitParent = parentDir !== undefined && parentDir !== null && parentDir !== "";
    if (hasExplicitParent) {
        if (!isSafeSingleSegment(archiveName)) {
            throw createCodedError(
                "Enter a valid archive filename without path separators or traversal.",
                "invalid_path"
            );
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
            throw createCodedError(
                "Enter a valid archive filename without path separators or traversal.",
                "invalid_path"
            );
        }
        throw createCodedError("Invalid system path.", "invalid_path");
    }
    if (
        trimmed === "~" ||
        trimmed.endsWith("/") ||
        trimmed.endsWith("\\") ||
        (isTildeShorthand(trimmed) && trimmed.slice(1).replace(/^[/\\]+/, "").length === 0)
    ) {
        throw createCodedError(
            "Enter a valid archive filename without path separators or traversal.",
            "invalid_path"
        );
    }
    const resolved = resolveValidatedSystemPath(trimmed, homePath, separator);
    if (
        resolved.endsWith("/") ||
        resolved.endsWith("\\") ||
        getParentPath(resolved, "system") === null ||
        !isSafeSingleSegment(extractBasename(resolved))
    ) {
        throw createCodedError(
            "Enter a valid archive filename without path separators or traversal.",
            "invalid_path"
        );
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
        throw createCodedError("Invalid entry list.", "invalid_path");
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
        throw createCodedError("Invalid system path.", "invalid_path");
    }
    const expanded =
        homePath.length > 0 && isTildeShorthand(rawPath)
            ? expandHomeShorthand(rawPath, homePath, separator)
            : rawPath;
    if (isTildeShorthand(expanded) || !isSafeSystemPath(expanded)) {
        throw createCodedError("Invalid system path.", "invalid_path");
    }
    return expanded;
}

/**
 * Validates a list of Trash entry IDs (bounded array of non-empty, control/BiDi-free strings).
 * @param {unknown} trashIds Candidate Trash ID list.
 * @returns {Array<string>}
 */
export function resolveValidatedTrashIds(trashIds) {
    if (!Array.isArray(trashIds)) {
        throw createCodedError("Invalid Trash entry list.", "invalid_path");
    }
    if (trashIds.length > MAX_TRASH_RESTORE_BATCH) {
        throw createCodedError("Trash restore batch exceeds maximum allowed entries.", "invalid_path");
    }
    /** @type {Array<string>} */
    const validated = [];
    for (const rawId of trashIds) {
        if (
            typeof rawId !== "string" ||
            rawId.length === 0 ||
            rawId.length > MAX_TRASH_ID_LENGTH ||
            rawId.trim().length === 0 ||
            stripControlCharacters(rawId) !== rawId
        ) {
            throw createCodedError("Invalid Trash entry ID.", "invalid_path");
        }
        validated.push(rawId);
    }
    return validated;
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
    const conflictPolicy = normalizeConflictPolicy(record.conflictPolicy, null);
    if (conflictPolicy !== null) {
        clean.conflictPolicy = conflictPolicy;
    }
    const safeJobId = sanitizeJobId(record.jobId);
    if (safeJobId.length > 0) {
        clean.jobId = safeJobId;
    }
    return clean;
}

/**
 * Returns true when `code` is a forbidden C0/DEL/C1 control or Unicode BiDi override/isolate code unit.
 * @param {number} code UTF-16 code unit.
 * @returns {boolean}
 */
function isForbiddenControlOrBidiCode(code) {
    return (
        code <= 0x1f ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x061c ||
        code === 0x200e ||
        code === 0x200f ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
    );
}

/**
 * Normalizes a host `SystemTrashEntry` into an `ExplorerEntry` or `null` when malformed,
 * stripping control/BiDi characters from `trashId`, `trashPath`, `name`, and `fallbackName`.
 * @param {SystemTrashEntry | null | undefined} item Raw host trash item.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
function normalizeTrashEntry(item) {
    if (!item || typeof item !== "object") {
        return null;
    }
    const hasRawId = typeof item.id === "string" && item.id.length > 0;
    const cleanTrashId = hasRawId ? stripControlCharacters(item.id, MAX_TRASH_ID_LENGTH).trim() : "";
    if (hasRawId && cleanTrashId.length === 0) {
        return null;
    }
    const cleanTrashPath =
        typeof item.trashPath === "string" && item.trashPath.length > 0
            ? stripControlCharacters(item.trashPath, MAX_TRASH_ID_LENGTH).trim()
            : "";
    const entryPath = cleanTrashPath || cleanTrashId;
    const resolvedTrashId = cleanTrashId || cleanTrashPath;
    if (entryPath.length === 0 || resolvedTrashId.length === 0) {
        return null;
    }
    const fallbackName =
        stripControlCharacters(extractBasename(entryPath) || entryPath).trim() || resolvedTrashId;
    const cleanName =
        typeof item.name === "string" && item.name.length > 0 ? stripControlCharacters(item.name).trim() : "";
    const name = cleanName || fallbackName;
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
        trashId: resolvedTrashId,
    };
}

/**
 * Precomputes prefix and UTF-8 byte length once for an already-validated listing parent directory.
 * @param {{ parentPath?: string, separator?: "/" | "\\" } | null | undefined} parentContext Caller parent context.
 * @returns {{ isWindowsParent: boolean, parentUtf8Bytes: number, prefix: string } | null}
 */
function prepareValidatedParentContext(parentContext) {
    if (!parentContext || typeof parentContext !== "object") {
        return null;
    }
    const parentPath = parentContext.parentPath;
    if (typeof parentPath !== "string" || isTildeShorthand(parentPath) || !isSafeSystemPath(parentPath)) {
        return null;
    }
    const isWindowsParent = WINDOWS_DRIVE_PATTERN.test(parentPath);
    const separator =
        parentContext.separator === "\\" || (isWindowsParent && parentPath.includes("\\")) ? "\\" : "/";
    const prefix =
        parentPath.endsWith("/") || parentPath.endsWith("\\") ? parentPath : `${parentPath}${separator}`;
    return {
        isWindowsParent,
        parentUtf8Bytes: measureUtf8ByteLength(prefix),
        prefix,
    };
}

/**
 * Resolves a validated synthesized destination path for legacy hosts omitting transfer outcomes,
 * falling back to `extractBasename(entry.path)` when `entry.name` is missing or unsafe.
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Source entry.
 * @param {string} targetDir Validated destination directory.
 * @param {"/" | "\\"} separator Native platform separator.
 * @returns {string | null}
 */
function resolveSynthesizedDestinationPath(entry, targetDir, separator) {
    const primaryName =
        typeof entry?.name === "string" &&
        entry.name.length > 0 &&
        !entry.name.includes("/") &&
        !entry.name.includes("\\")
            ? entry.name
            : "";
    if (primaryName.length > 0) {
        const candidate = joinDirectoryPath(targetDir, primaryName, "system", separator);
        if (!isTildeShorthand(candidate) && isSafeSystemPath(candidate)) {
            return candidate;
        }
    }
    const fallbackName = extractBasename(entry?.path);
    if (fallbackName.length > 0 && fallbackName !== "/") {
        const fallbackCandidate = joinDirectoryPath(targetDir, fallbackName, "system", separator);
        if (!isTildeShorthand(fallbackCandidate) && isSafeSystemPath(fallbackCandidate)) {
            return fallbackCandidate;
        }
    }
    return null;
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

/**
 * Fast-path validator for direct children of an already-validated listing parent directory.
 * Returns the validated `leaf` string on a valid direct child, `false` when the direct child leaf
 * fails security or byte-length invariants, or `null` to fall back to full `isSafeSystemPath`.
 * @param {string} rawPath Candidate entry path.
 * @param {{ isWindowsParent: boolean, parentUtf8Bytes: number, prefix: string }} validatedParent Pre-validated parent context.
 * @returns {string | false | null}
 */
function validateDirectChildLeaf(rawPath, validatedParent) {
    const { isWindowsParent, parentUtf8Bytes, prefix } = validatedParent;
    if (!rawPath.startsWith(prefix)) {
        return null;
    }
    const leaf = rawPath.slice(prefix.length);
    if (leaf.length === 0 || leaf.includes("/") || leaf.includes("\\")) {
        return null;
    }
    if (leaf.trimEnd().length !== leaf.length || (isWindowsParent && leaf.includes(":"))) {
        return false;
    }
    let leafUtf8Bytes = 0;
    for (let index = 0; index < leaf.length; index += 1) {
        const code = leaf.charCodeAt(index);
        if (isForbiddenControlOrBidiCode(code)) {
            return false;
        }
        if (code < 0x80) {
            leafUtf8Bytes += 1;
        } else if (code < 0x800) {
            leafUtf8Bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdfff) {
            if (code > 0xdbff || index + 1 >= leaf.length) {
                return false;
            }
            const nextCode = leaf.charCodeAt(index + 1);
            if (nextCode < 0xdc00 || nextCode > 0xdfff) {
                return false;
            }
            leafUtf8Bytes += 4;
            index += 1;
        } else {
            leafUtf8Bytes += 3;
        }
    }
    if (parentUtf8Bytes + leafUtf8Bytes > MAX_SYSTEM_PATH_BYTES) {
        return false;
    }
    const firstCode = leaf.charCodeAt(0);
    const strippedLeaf =
        leaf.endsWith(".") || firstCode === 0x20 || firstCode > 0x7f
            ? leaf.trim().replace(TRAILING_DOTS_AND_SPACES_PATTERN, "")
            : leaf;
    if (strippedLeaf.length === 0 || strippedLeaf === "." || strippedLeaf === "..") {
        return false;
    }
    return leaf;
}
