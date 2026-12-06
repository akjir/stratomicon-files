// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure search query parsing (`ext:...`), five-mode sorting, config normalization,
 * file-category classification, and human-readable formatters for `stratomicon-files`.
 */

import {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    expandHomeShorthand,
    extractLocationTitle,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    normalizePathForCompare,
    resolveImmediateChildPath,
    stripControlCharacters,
} from "./file_browser_paths.js";

const ARCHIVE_EXTENSIONS = Object.freeze(new Set(["7z", "bz2", "gz", "nomp", "rar", "tar", "xz", "zip"]));
const AUDIO_EXTENSIONS = Object.freeze(new Set(["aac", "flac", "m4a", "mp3", "ogg", "opus", "wav"]));
const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const CODE_EXTENSIONS = Object.freeze(
    new Set([
        "c", "cc", "cpp", "css", "go", "h", "hpp", "html", "java", "js", "json", "jsx",
        "kt", "mjs", "py", "qml", "rs", "sh", "sql", "toml", "ts", "tsx", "xml", "yaml", "yml",
    ])
);
const DOCUMENT_EXTENSIONS = Object.freeze(new Set(["csv", "doc", "docx", "md", "odt", "rtf", "txt"]));
const IMAGE_EXTENSIONS = Object.freeze(
    new Set(["avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"])
);
const MAX_ERROR_LENGTH = 240;
const MAX_PINNED_LIST = 64;
const MAX_QUERY_LENGTH = 160;
const VIDEO_EXTENSIONS = Object.freeze(new Set(["avi", "mkv", "mov", "mp4", "webm"]));

export const OPTION_FOLDERS_FIRST = "folders_first";
export const OPTION_HIDDEN_PLACES = "hidden_places";
export const OPTION_PINNED_PATHS = "pinned_paths";
export const OPTION_SHOW_HIDDEN = "show_hidden";
export const OPTION_SORT_BY = "sort_by";
export const OPTION_START_SPLIT = "start_split";
export const OPTION_VIEW_MODE = "view_mode";
export const PLUGIN_ID = "stratomicon-files";
export const VALID_SORT_FIELDS = Object.freeze(new Set(["name", "kind", "newest", "oldest", "size"]));
export const VALID_VIEW_MODES = Object.freeze(new Set(["list", "grid", "columns"]));
export const VIEWPORT_ID = "stratomicon-files:files-browser";

export {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    expandHomeShorthand,
    extractLocationTitle,
    extractLowercaseExtension,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    normalizePathForCompare,
    resolveImmediateChildPath,
    stripControlCharacters,
};

/**
 * Classifies an explorer entry into a canonical file-type category for icons and SVG placeholders.
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @returns {"archive" | "audio" | "code" | "document" | "folder" | "generic" | "image" | "nom" | "pdf" | "video"}
 */
export function classifyFileCategory(entry) {
    if (entry?.isDir) {
        return "folder";
    }
    const ext = resolveLowercaseExtension(entry);
    if (ext === "nom") {
        return "nom";
    }
    if (ext === "pdf") {
        return "pdf";
    }
    if (IMAGE_EXTENSIONS.has(ext)) {
        return "image";
    }
    if (ARCHIVE_EXTENSIONS.has(ext)) {
        return "archive";
    }
    if (AUDIO_EXTENSIONS.has(ext)) {
        return "audio";
    }
    if (VIDEO_EXTENSIONS.has(ext)) {
        return "video";
    }
    if (CODE_EXTENSIONS.has(ext)) {
        return "code";
    }
    if (DOCUMENT_EXTENSIONS.has(ext)) {
        return "document";
    }
    return "generic";
}

/**
 * Formats an epoch millisecond timestamp as `"12/6/26 10:46 AM"` for the Details inspector.
 * @param {number | null | undefined} epochMs Milliseconds since Unix epoch.
 * @returns {string}
 */
export function formatDetailedTimestamp(epochMs) {
    if (typeof epochMs !== "number" || !Number.isFinite(epochMs) || epochMs <= 0) {
        return "Unavailable";
    }
    const date = new Date(epochMs);
    return `${formatShortDate(date)} ${formatShortTime(date)}`;
}

/**
 * Formats an entry timestamp as `"10:18 AM"` for same-day entries or `"12/4/26"` for older dates.
 * @param {number | null | undefined} epochMs Entry timestamp in milliseconds.
 * @param {number} [nowMs] Reference current timestamp in milliseconds.
 * @returns {string}
 */
export function formatEntryTimestamp(epochMs, nowMs = Date.now()) {
    if (typeof epochMs !== "number" || !Number.isFinite(epochMs) || epochMs <= 0) {
        return "";
    }
    const date = new Date(epochMs);
    const now = new Date(nowMs);
    const sameDay =
        date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate();
    return sameDay ? formatShortTime(date) : formatShortDate(date);
}

/**
 * Returns a human-readable Folio-style file kind subtitle (`"PNG image"`, `"ZIP archive"`, `"Folder"`).
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @returns {string}
 */
export function formatFileKindLabel(entry) {
    if (entry?.isDir) {
        return "Folder";
    }
    const ext = resolveLowercaseExtension(entry);
    const upper = ext.toUpperCase();
    const category = classifyFileCategory(entry);
    if (category === "nom") {
        return "NOM document";
    }
    if (category === "pdf") {
        return "PDF document";
    }
    if (category === "image") {
        return `${upper} image`;
    }
    if (category === "archive") {
        return `${upper} archive`;
    }
    if (category === "audio") {
        return `${upper} audio`;
    }
    if (category === "video") {
        return `${upper} video`;
    }
    if (category === "code") {
        return `${upper} source`;
    }
    if (category === "document") {
        return `${upper} text`;
    }
    return upper ? `${upper} file` : "File";
}

/**
 * Formats a byte length using binary KiB/MiB/GiB units with Folio labels (`936 B`, `77.9 KB`, `1.4 MB`).
 * @param {unknown} rawByteCount Byte length.
 * @returns {string}
 */
export function formatFileSize(rawByteCount) {
    if (typeof rawByteCount !== "number" || !Number.isFinite(rawByteCount) || rawByteCount <= 0) {
        return "0 B";
    }
    if (rawByteCount < BYTES_PER_KB) {
        return `${Math.floor(rawByteCount)} B`;
    }
    if (rawByteCount < BYTES_PER_MB) {
        return `${(rawByteCount / BYTES_PER_KB).toFixed(1)} KB`;
    }
    if (rawByteCount < BYTES_PER_GB) {
        return `${(rawByteCount / BYTES_PER_MB).toFixed(1)} MB`;
    }
    return `${(rawByteCount / BYTES_PER_GB).toFixed(1)} GB`;
}

/**
 * Formats a folder's direct child count (`"Empty"`, `"1 item"`, `"15 items"`).
 * @param {number | null | undefined} childCount Direct child count.
 * @returns {string}
 */
export function formatFolderItemCount(childCount) {
    if (typeof childCount !== "number" || !Number.isFinite(childCount) || childCount < 0) {
        return "";
    }
    if (childCount === 0) {
        return "Empty";
    }
    return childCount === 1 ? "1 item" : `${Math.floor(childCount)} items`;
}

/**
 * Formats an unknown error into a bounded, control-stripped status message.
 * @param {unknown} error Caught exception.
 * @returns {string}
 */
export function formatPluginError(error) {
    let rawMessage = "";
    if (typeof error === "string") {
        rawMessage = error;
    } else if (error && typeof error === "object" && typeof (/** @type {{ message?: unknown }} */ (error).message) === "string") {
        rawMessage = /** @type {{ message: string }} */ (error).message;
    }
    const cleaned = stripControlCharacters(rawMessage).trim();
    if (cleaned.length > 0) {
        return cleaned.slice(0, MAX_ERROR_LENGTH);
    }
    return "Stratomicon files operation failed.";
}

/**
 * Tests whether an entry matches a parsed Folio-style search filter (`name` and `ext:a,b`).
 * @param {{ extension?: string, isDir?: boolean, name: string, path: string }} entry Candidate entry.
 * @param {ParsedSearchQuery} parsedQuery Parsed search query.
 * @returns {boolean}
 */
export function matchesSearchFilter(entry, parsedQuery) {
    if (parsedQuery.extensions.length > 0) {
        if (entry.isDir) {
            return false;
        }
        const ext = resolveLowercaseExtension(entry);
        if (!parsedQuery.extensions.includes(ext)) {
            return false;
        }
    }
    if (parsedQuery.nameQuery.length > 0) {
        const haystack = `${entry.name} ${entry.path}`.toLowerCase();
        return haystack.includes(parsedQuery.nameQuery);
    }
    return true;
}

/**
 * Normalizes persisted `config.nom` plugin preferences safely without prototype pollution.
 * @param {unknown} rawConfig Raw configuration section.
 * @returns {NormalizedPluginConfig}
 */
export function normalizeConfigOptions(rawConfig) {
    /** @type {NormalizedPluginConfig} */
    const defaults = {
        foldersFirst: true,
        hiddenPlaces: [],
        pinnedPaths: [],
        showHidden: false,
        sortBy: "name",
        startSplit: false,
        viewMode: "list",
    };
    if (typeof rawConfig !== "object" || rawConfig === null || Array.isArray(rawConfig)) {
        return defaults;
    }
    const record = /** @type {Record<string, unknown>} */ (rawConfig);
    return {
        foldersFirst: readOwnBool(record, OPTION_FOLDERS_FIRST, true),
        hiddenPlaces: readOwnSafePathList(record, OPTION_HIDDEN_PLACES),
        pinnedPaths: readOwnSafePathList(record, OPTION_PINNED_PATHS),
        showHidden: readOwnBool(record, OPTION_SHOW_HIDDEN, false),
        sortBy: normalizeSortField(readOwnValue(record, OPTION_SORT_BY)),
        startSplit: readOwnBool(record, OPTION_START_SPLIT, false),
        viewMode: normalizeViewMode(readOwnValue(record, OPTION_VIEW_MODE)),
    };
}

/**
 * Normalizes a sort key into one of `"name"`, `"kind"`, `"newest"`, `"oldest"`, or `"size"`.
 * @param {unknown} rawSort Raw sort key.
 * @returns {"kind" | "name" | "newest" | "oldest" | "size"}
 */
export function normalizeSortField(rawSort) {
    if (typeof rawSort === "string" && VALID_SORT_FIELDS.has(rawSort)) {
        return /** @type {"kind" | "name" | "newest" | "oldest" | "size"} */ (rawSort);
    }
    return "name";
}

/**
 * Normalizes a pane view mode into `"list"`, `"grid"`, or `"columns"`.
 * @param {unknown} rawMode Raw view mode.
 * @returns {"columns" | "grid" | "list"}
 */
export function normalizeViewMode(rawMode) {
    if (typeof rawMode === "string" && VALID_VIEW_MODES.has(rawMode)) {
        return /** @type {"columns" | "grid" | "list"} */ (rawMode);
    }
    return "list";
}

/**
 * Parses a Folio-style search query supporting name terms and `ext:jpg,png` extension lists.
 * @param {unknown} rawQuery User search input.
 * @returns {ParsedSearchQuery}
 */
export function parseSearchQuery(rawQuery) {
    const cleaned =
        typeof rawQuery === "string"
            ? stripControlCharacters(rawQuery).trim().slice(0, MAX_QUERY_LENGTH)
            : "";
    if (cleaned.length === 0) {
        return { extensions: [], nameQuery: "", raw: "" };
    }
    const nameTokens = [];
    const extensionSet = new Set();
    for (const token of cleaned.split(/\s+/)) {
        if (token.toLowerCase().startsWith("ext:")) {
            collectExtensionTokens(token.slice(4), extensionSet);
        } else if (token.length > 0) {
            nameTokens.push(token.toLowerCase());
        }
    }
    return {
        extensions: [...extensionSet],
        nameQuery: nameTokens.join(" "),
        raw: cleaned,
    };
}

/**
 * Returns a new deterministically sorted copy of `entries` respecting `sortBy` and `foldersFirst`.
 * @template {{ extension?: string, isDir: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
 * @param {ReadonlyArray<T>} entries Input directory entries.
 * @param {{ foldersFirst?: boolean, sortBy?: string }} [options] Sort options.
 * @returns {Array<T>}
 */
export function sortEntries(entries, options = {}) {
    const foldersFirst = options.foldersFirst !== false;
    const sortBy = normalizeSortField(options.sortBy);
    return [...entries].sort((left, right) => {
        if (foldersFirst && left.isDir !== right.isDir) {
            return left.isDir ? -1 : 1;
        }
        return compareBySortField(left, right, sortBy);
    });
}

/**
 * Adds sanitized comma-separated extension filters into `targetSet`.
 * @param {string} rawList Comma-separated extension list after `ext:`.
 * @param {Set<string>} targetSet Destination extension set.
 */
function collectExtensionTokens(rawList, targetSet) {
    for (const part of rawList.split(",")) {
        const normalized = part.replace(/^\.+/, "").trim().toLowerCase();
        if (normalized.length > 0 && normalized.length <= 32) {
            targetSet.add(normalized);
        }
    }
}

/**
 * Compares two entries using `sortBy` with deterministic case-insensitive name tie-breaking.
 * @param {{ extension?: string, isDir: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} left Left entry.
 * @param {{ extension?: string, isDir: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} right Right entry.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @returns {number}
 */
function compareBySortField(left, right, sortBy) {
    if (sortBy === "size") {
        const leftSize = left.sizeBytes ?? 0;
        const rightSize = right.sizeBytes ?? 0;
        if (rightSize !== leftSize) {
            return rightSize - leftSize;
        }
    } else if (sortBy === "newest" || sortBy === "oldest") {
        const leftTime = typeof left.modifiedAtMs === "number" ? left.modifiedAtMs : -1;
        const rightTime = typeof right.modifiedAtMs === "number" ? right.modifiedAtMs : -1;
        if (leftTime !== rightTime) {
            if (leftTime < 0) {
                return 1;
            }
            if (rightTime < 0) {
                return -1;
            }
            return sortBy === "newest" ? rightTime - leftTime : leftTime - rightTime;
        }
    } else if (sortBy === "kind") {
        const leftKind = `${classifyFileCategory(left)}:${resolveLowercaseExtension(left)}`;
        const rightKind = `${classifyFileCategory(right)}:${resolveLowercaseExtension(right)}`;
        if (leftKind !== rightKind) {
            return leftKind < rightKind ? -1 : 1;
        }
    }

    const leftLower = left.name.toLowerCase();
    const rightLower = right.name.toLowerCase();
    if (leftLower !== rightLower) {
        return leftLower < rightLower ? -1 : 1;
    }
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/**
 * Formats a `Date` as compact `M/D/YY` (`12/4/26`).
 * @param {Date} date Date instance.
 * @returns {string}
 */
function formatShortDate(date) {
    const yearShort = String(date.getFullYear()).slice(-2);
    return `${date.getMonth() + 1}/${date.getDate()}/${yearShort}`;
}

/**
 * Formats a `Date` as compact `H:MM AM/PM` (`10:18 AM`).
 * @param {Date} date Date instance.
 * @returns {string}
 */
function formatShortTime(date) {
    const rawHours = date.getHours();
    const suffix = rawHours >= 12 ? "PM" : "AM";
    const hours12 = rawHours % 12 || 12;
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours12}:${minutes} ${suffix}`;
}

/**
 * Reads an own boolean property from `record` safely.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @param {boolean} fallback Default boolean value.
 * @returns {boolean}
 */
function readOwnBool(record, key, fallback) {
    const value = readOwnValue(record, key);
    return typeof value === "boolean" ? value : fallback;
}

/**
 * Reads a bounded array of safe vault or system paths from `record`.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @returns {Array<string>}
 */
function readOwnSafePathList(record, key) {
    const raw = readOwnValue(record, key);
    if (!Array.isArray(raw)) {
        return [];
    }
    const result = [];
    const seen = new Set();
    const limit = Math.min(raw.length, MAX_PINNED_LIST);
    for (let index = 0; index < limit; index += 1) {
        const item = raw[index];
        if (typeof item !== "string" || seen.has(item)) {
            continue;
        }
        if (isSafeVaultRelativePath(item) || isSafeSystemPath(item)) {
            seen.add(item);
            result.push(item);
        }
    }
    return result;
}

/**
 * Reads an own property safely via `Object.hasOwn`.
 * @param {Record<string, unknown>} record Source record.
 * @param {string} key Property key.
 * @returns {unknown}
 */
function readOwnValue(record, key) {
    return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Resolves a normalized lowercase extension from an entry object.
 * @param {{ extension?: string, name?: string }} entry Explorer entry.
 * @returns {string}
 */
function resolveLowercaseExtension(entry) {
    if (typeof entry?.extension === "string" && entry.extension.length > 0) {
        return entry.extension.replace(/^\.+/, "").toLowerCase();
    }
    return typeof entry?.name === "string" ? extractLowercaseExtension(entry.name) : "";
}

/**
 * @typedef {{
 *   extensions: Array<string>,
 *   nameQuery: string,
 *   raw: string,
 * }} ParsedSearchQuery
 */

/**
 * @typedef {{
 *   foldersFirst: boolean,
 *   hiddenPlaces: Array<string>,
 *   pinnedPaths: Array<string>,
 *   showHidden: boolean,
 *   sortBy: "kind" | "name" | "newest" | "oldest" | "size",
 *   startSplit: boolean,
 *   viewMode: "columns" | "grid" | "list",
 * }} NormalizedPluginConfig
 */
