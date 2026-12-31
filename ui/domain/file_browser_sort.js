// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure file-category classification, natural five-mode directional sorting,
 * search query parsing/filtering, display subpath formatting, and zero-regex
 * highlight segmentation for `stratomicon-files`.
 */

import {
    isWithinScalarLimit,
    stripControlCharacters,
    WINDOWS_DRIVE_PATTERN,
} from "./file_browser_path_security.js";
import {
    extractLowercaseExtension,
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    NATURAL_NAME_COLLATOR,
    normalizePathForCompare,
    resolvePathMode,
    stripCaseInsensitivePrefix,
    WINDOWS_DRIVE_PREFIX_PATTERN,
} from "./file_browser_paths.js";
import { EMPTY_STRING_SET } from "./file_browser_ui_helpers.js";

const ARCHIVE_EXTENSIONS = Object.freeze(new Set(["7z", "bz2", "gz", "nomp", "rar", "tar", "xz", "zip"]));
const ASCII_PRIMARY_WEIGHTS = buildAsciiPrimaryWeightTable();
const AUDIO_EXTENSIONS = Object.freeze(new Set(["aac", "flac", "m4a", "mp3", "ogg", "opus", "wav"]));
const CODE_EXTENSIONS = Object.freeze(
    new Set([
        "c", "cc", "cpp", "css", "go", "h", "hpp", "html", "java", "js", "json", "jsx",
        "kt", "mjs", "py", "qml", "rs", "sh", "sql", "toml", "ts", "tsx", "xml", "yaml", "yml",
    ])
);
const DOCUMENT_EXTENSIONS = Object.freeze(
    new Set(["csv", "doc", "docx", "epub", "md", "odp", "ods", "odt", "ppt", "pptx", "rtf", "txt", "xls", "xlsx"])
);
const IMAGE_EXTENSIONS = Object.freeze(
    new Set([
        "avif", "bmp", "gif", "heic", "heif", "ico", "jpeg", "jpg", "jxl", "kra", "png", "psd",
        "svg", "tif", "tiff", "webp", "xcf",
    ])
);
const INTERNAL_SORT_DIRECTIONS = new Set(["asc", "desc"]);
const INTERNAL_SORT_FIELDS = new Set(["name", "kind", "newest", "oldest", "size"]);
const MAX_FAST_ASCII_SIGNIFICANT_DIGITS = 250;
const MAX_HIGHLIGHT_RANGES_PER_TOKEN = 256;
const MAX_HIGHLIGHT_SPANS = 64;
const MAX_QUERY_LENGTH = 160;
const VIDEO_EXTENSIONS = Object.freeze(
    new Set(["3gp", "avi", "flv", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "ogv", "webm", "wmv"])
);

export const VALID_SORT_DIRECTIONS = createReadonlyStringSet(INTERNAL_SORT_DIRECTIONS);
export const VALID_SORT_FIELDS = createReadonlyStringSet(INTERNAL_SORT_FIELDS);

let cachedHighlightNameQuery = "";
let cachedHighlightRawQuery = "";
let cachedSearchRootIsWindows = false;
/** @type {"system" | "vault"} */
let cachedSearchRootMode = "vault";
let cachedSearchRootNormalized = "";
let cachedSearchRootPrefix = "";
let cachedSearchRootRaw = "";

/**
 * Classifies a normalized lowercase extension (without leading dot) into a canonical file-type category.
 * @param {string} lowercaseExtension Normalized lowercase extension without leading dot.
 * @returns {"archive" | "audio" | "code" | "document" | "generic" | "image" | "nom" | "pdf" | "video"}
 */
export function classifyExtensionCategory(lowercaseExtension) {
    if (lowercaseExtension === "nom") {
        return "nom";
    }
    if (lowercaseExtension === "pdf") {
        return "pdf";
    }
    if (IMAGE_EXTENSIONS.has(lowercaseExtension)) {
        return "image";
    }
    if (ARCHIVE_EXTENSIONS.has(lowercaseExtension)) {
        return "archive";
    }
    if (AUDIO_EXTENSIONS.has(lowercaseExtension)) {
        return "audio";
    }
    if (VIDEO_EXTENSIONS.has(lowercaseExtension)) {
        return "video";
    }
    if (CODE_EXTENSIONS.has(lowercaseExtension)) {
        return "code";
    }
    if (DOCUMENT_EXTENSIONS.has(lowercaseExtension)) {
        return "document";
    }
    return "generic";
}

/**
 * Classifies an explorer entry into a canonical file-type category for icons and SVG placeholders.
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @returns {"archive" | "audio" | "code" | "document" | "folder" | "generic" | "image" | "nom" | "pdf" | "video"}
 */
export function classifyFileCategory(entry) {
    return entry?.isDir ? "folder" : classifyExtensionCategory(resolveLowercaseExtension(entry));
}

/**
 * Computes a concise display parent subpath for directory search results and Recents rows.
 * @param {{ path?: string } | null | undefined} entry Explorer entry.
 * @param {{ data?: { path?: string } | null, key?: string, kind?: string, path?: string } | null | undefined} location Active location.
 * @param {{ homeLabel?: string, homePath?: string, mode?: "system" | "vault", pathSeparator?: "/" | "\\" } | null | undefined} [capabilities] Adapter capabilities.
 * @returns {string}
 */
export function computeEntryDisplaySubpath(entry, location, capabilities) {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0 || !location || typeof location !== "object") {
        return "";
    }
    const mode = resolveEntryPathMode(entry.path, capabilities);
    if (location.kind === "directory") {
        return computeDirectoryDisplaySubpath(entry.path, getLocationPath(location), mode);
    }
    return location.kind === "recents" ? computeRecentsDisplaySubpath(entry.path, mode, capabilities) : "";
}

/**
 * Computes the search-relative portion of `entryPath` after stripping an optional `rootPath` ancestor prefix.
 * @param {string} entryPath Candidate entry path.
 * @param {string} rootPath Active search root directory path.
 * @returns {string}
 */
export function computeSearchRelativePath(entryPath, rootPath) {
    if (typeof entryPath !== "string" || entryPath.length === 0) {
        return "";
    }
    if (typeof rootPath !== "string" || rootPath.length === 0) {
        return entryPath;
    }
    resolveCachedSearchRoot(rootPath);
    if (cachedSearchRootNormalized.length === 0) {
        return normalizePathForCompare(entryPath, cachedSearchRootMode);
    }
    if (!cachedSearchRootIsWindows) {
        if (entryPath === cachedSearchRootNormalized) {
            return "";
        }
        if (isCleanPrefixedPath(entryPath, cachedSearchRootPrefix, cachedSearchRootMode)) {
            return entryPath.slice(cachedSearchRootPrefix.length);
        }
    }
    const normalizedEntry = normalizePathForCompare(entryPath, cachedSearchRootMode);
    if (cachedSearchRootIsWindows) {
        return stripCaseInsensitivePrefix(normalizedEntry, cachedSearchRootNormalized);
    }
    if (normalizedEntry === cachedSearchRootNormalized) {
        return "";
    }
    return normalizedEntry.startsWith(cachedSearchRootPrefix)
        ? normalizedEntry.slice(cachedSearchRootPrefix.length)
        : normalizedEntry;
}

/**
 * Wraps an internal `Set<string>` in a frozen read-only facade preventing external mutation.
 * @param {Set<string>} sourceSet Backing string set.
 * @returns {Readonly<{ has: (value: string) => boolean, size: number, values: () => IterableIterator<string>, [Symbol.iterator]: () => IterableIterator<string> }>}
 */
export function createReadonlyStringSet(sourceSet) {
    return Object.freeze({
        get size() {
            return sourceSet.size;
        },
        has(value) {
            return sourceSet.has(value);
        },
        values() {
            return sourceSet.values();
        },
        [Symbol.iterator]() {
            return sourceSet.values();
        },
    });
}

/**
 * Returns the default sort direction (`"asc"` or `"desc"`) for a canonical sort field.
 * @param {string} sortBy Canonical sort field.
 * @returns {"asc" | "desc"}
 */
export function defaultSortDirectionForField(sortBy) {
    return sortBy === "newest" || sortBy === "size" ? "desc" : "asc";
}

/**
 * Tests whether an entry matches a parsed Folio-style search filter (`name` and `ext:a,b`),
 * excluding `rootPath` ancestor prefixes from path matching when `rootPath` is provided.
 * @param {{ extension?: string, isDir?: boolean, name: string, path: string }} entry Candidate entry.
 * @param {ParsedSearchQuery} parsedQuery Parsed search query.
 * @param {string} [rootPath] Optional active search root path excluded from path matching.
 * @returns {boolean}
 */
export function matchesSearchFilter(entry, parsedQuery, rootPath = "") {
    if (parsedQuery.extensions.length > 0) {
        if (entry.isDir) {
            return false;
        }
        const extension = resolveLowercaseExtension(entry);
        const matchesExtension =
            parsedQuery.extensionSet instanceof Set
                ? parsedQuery.extensionSet.has(extension)
                : parsedQuery.extensions.includes(extension);
        if (!matchesExtension) {
            return false;
        }
    }
    if (parsedQuery.nameQuery.length > 0) {
        const nameLower = typeof entry.name === "string" ? entry.name.toLowerCase() : "";
        if (nameLower.includes(parsedQuery.nameQuery)) {
            return true;
        }
        return computeSearchRelativePath(entry.path, rootPath).toLowerCase().includes(parsedQuery.nameQuery);
    }
    return true;
}

/**
 * Normalizes a sort direction into `"asc"` or `"desc"`, falling back to the field default.
 * @param {unknown} rawDirection Candidate sort direction.
 * @param {string} [fallbackSortBy] Sort field used when `rawDirection` is absent or invalid.
 * @returns {"asc" | "desc"}
 */
export function normalizeSortDirection(rawDirection, fallbackSortBy = "name") {
    if (typeof rawDirection === "string" && INTERNAL_SORT_DIRECTIONS.has(rawDirection)) {
        return /** @type {"asc" | "desc"} */ (rawDirection);
    }
    return defaultSortDirectionForField(normalizeSortField(fallbackSortBy));
}

/**
 * Normalizes a sort key into one of `"name"`, `"kind"`, `"newest"`, `"oldest"`, or `"size"`.
 * @param {unknown} rawSort Raw sort key.
 * @returns {"kind" | "name" | "newest" | "oldest" | "size"}
 */
export function normalizeSortField(rawSort) {
    if (typeof rawSort === "string" && INTERNAL_SORT_FIELDS.has(rawSort)) {
        return /** @type {"kind" | "name" | "newest" | "oldest" | "size"} */ (rawSort);
    }
    return "name";
}

/**
 * Parses a Folio-style search query supporting name terms and `ext:jpg,png` extension lists.
 * @param {unknown} rawQuery User search input.
 * @returns {ParsedSearchQuery}
 */
export function parseSearchQuery(rawQuery) {
    const cleaned =
        typeof rawQuery === "string"
            ? stripControlCharacters(rawQuery.trim(), MAX_QUERY_LENGTH).trim()
            : "";
    if (cleaned.length === 0) {
        return { extensionSet: EMPTY_STRING_SET, extensions: [], nameQuery: "", raw: "" };
    }
    const nameTokens = [];
    /** @type {Set<string>} */
    const extensionSet = new Set();
    for (const token of cleaned.split(/\s+/)) {
        if (token.toLowerCase().startsWith("ext:")) {
            collectExtensionTokens(token.slice(4), extensionSet);
        } else if (token.length > 0) {
            nameTokens.push(token.toLowerCase());
        }
    }
    return {
        extensionSet: extensionSet.size > 0 ? extensionSet : EMPTY_STRING_SET,
        extensions: [...extensionSet],
        nameQuery: nameTokens.join(" "),
        raw: cleaned,
    };
}

/**
 * Resolves a normalized lowercase extension from an entry object.
 * @param {{ extension?: string, name?: string }} entry Explorer entry.
 * @returns {string}
 */
export function resolveLowercaseExtension(entry) {
    if (typeof entry?.extension === "string") {
        const cleaned = entry.extension.replace(/^\.+/, "").toLowerCase();
        if (cleaned.length > 0) {
            return cleaned;
        }
    }
    return typeof entry?.name === "string" ? extractLowercaseExtension(entry.name) : "";
}

/**
 * Returns a new deterministically sorted copy of `entries` respecting `sortBy`, `sortDirection`,
 * natural alphanumeric name collation, and `foldersFirst`.
 * @template {{ extension?: string, isDir?: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
 * @param {ReadonlyArray<T>} entries Input directory entries.
 * @param {{ foldersFirst?: boolean, sortBy?: string, sortDirection?: "asc" | "desc" }} [options] Sort options.
 * @returns {Array<T>}
 */
export function sortEntries(entries, options = {}) {
    if (entries.length <= 1) {
        return [...entries];
    }
    const foldersFirst = options.foldersFirst !== false;
    const sortBy = normalizeSortField(options.sortBy);
    const sortDirection = normalizeSortDirection(options.sortDirection, sortBy);
    const decorated = new Array(entries.length);
    for (let index = 0; index < entries.length; index += 1) {
        decorated[index] = decorateEntryForSort(entries[index], sortBy);
    }
    decorated.sort((left, right) =>
        compareDecoratedEntries(left, right, sortBy, sortDirection, foldersFirst)
    );
    const sorted = new Array(decorated.length);
    for (let index = 0; index < decorated.length; index += 1) {
        sorted[index] = decorated[index].entry;
    }
    return sorted;
}

/**
 * Splits `text` into ordered matched/unmatched highlight segments for `rawQuery` without regexes.
 * Accepts either a raw query string or a pre-parsed `ParsedSearchQuery` object.
 * Guarantees concatenated segment `.text` equals `String(text ?? "")` verbatim and caps matched spans.
 * @param {unknown} text Candidate display string.
 * @param {unknown} rawQuery Raw search query string or pre-parsed `ParsedSearchQuery`.
 * @returns {Array<HighlightSegment>}
 */
export function splitHighlightSegments(text, rawQuery) {
    const source = typeof text === "string" ? text : String(text ?? "");
    if (source.length === 0) {
        return [];
    }
    const nameQuery = resolveHighlightNameQuery(rawQuery);
    if (nameQuery.length === 0) {
        return [{ match: false, text: source }];
    }
    const rawLower = source.toLowerCase();
    const indexMap = rawLower.length === source.length ? null : buildLowercaseIndexMap(source, rawLower);
    const lowerText = indexMap ? indexMap.lowerText : rawLower;

    /** @type {Array<HighlightRange>} */
    const rawRanges = [];
    collectTokenMatchRanges(source, lowerText, nameQuery, rawRanges, indexMap);
    const ranges =
        rawRanges.length > 0 || !nameQuery.includes(" ")
            ? rawRanges
            : collectMultiTokenMatchRanges(source, lowerText, nameQuery, indexMap);
    if (ranges.length === 0) {
        return [{ match: false, text: source }];
    }
    return buildHighlightSegmentsFromRanges(
        source,
        mergeAndCapHighlightRanges(ranges, MAX_HIGHLIGHT_SPANS)
    );
}

/**
 * Toggles a sort direction between `"asc"` and `"desc"`.
 * @param {unknown} currentDirection Active sort direction.
 * @returns {"asc" | "desc"}
 */
export function toggleSortDirection(currentDirection) {
    return currentDirection === "asc" ? "desc" : "asc";
}

function appendMappedBounds(startMap, endMap, sourceStart, sourceEnd, count) {
    for (let step = 0; step < count; step += 1) {
        startMap.push(sourceStart);
        endMap.push(sourceEnd);
    }
}

/**
 * Calibrates a 128-entry printable ASCII primary collation weight table directly from `NATURAL_NAME_COLLATOR`.
 * @returns {Int16Array}
 */
function buildAsciiPrimaryWeightTable() {
    /** @type {Array<number>} */
    const printableCodes = [];
    for (let code = 0x20; code <= 0x7e; code += 1) {
        printableCodes.push(code);
    }
    printableCodes.sort(
        (left, right) =>
            NATURAL_NAME_COLLATOR.compare(String.fromCharCode(left), String.fromCharCode(right)) ||
            left - right
    );
    const table = new Int16Array(128);
    table.fill(-1);
    let rank = 1;
    for (let index = 0; index < printableCodes.length; index += 1) {
        if (
            index > 0 &&
            NATURAL_NAME_COLLATOR.compare(
                String.fromCharCode(printableCodes[index - 1]),
                String.fromCharCode(printableCodes[index])
            ) !== 0
        ) {
            rank += 1;
        }
        table[printableCodes[index]] = rank;
    }
    return table;
}

function buildHighlightSegmentsFromRanges(source, ranges) {
    /** @type {Array<HighlightSegment>} */
    const segments = [];
    let cursor = 0;
    for (let index = 0; index < ranges.length; index += 1) {
        const range = ranges[index];
        if (range.start > cursor) {
            segments.push({ match: false, text: source.slice(cursor, range.start) });
        }
        if (range.end > range.start) {
            segments.push({ match: true, text: source.slice(range.start, range.end) });
        }
        cursor = Math.max(cursor, range.end);
    }
    if (cursor < source.length) {
        segments.push({ match: false, text: source.slice(cursor) });
    }
    return segments;
}

/**
 * Maps lowercase UTF-16 indices back to whole code-point spans in `source` when case folding changes length,
 * preserving full-string `rawLower` so contextual case folding (such as Greek final sigma) matches `matchesSearchFilter`.
 * @param {string} source Original source string.
 * @param {string} rawLower Precomputed `source.toLowerCase()`.
 * @returns {LowercaseIndexMap}
 */
function buildLowercaseIndexMap(source, rawLower) {
    /** @type {Array<number>} */
    const startMap = [];
    /** @type {Array<number>} */
    const endMap = [];
    let fallbackLower = "";
    for (let index = 0; index < source.length; ) {
        const codePoint = source.codePointAt(index) ?? 0;
        const step = codePoint > 0xffff ? 2 : 1;
        const lowered = source.slice(index, index + step).toLowerCase();
        fallbackLower += lowered;
        appendMappedBounds(startMap, endMap, index, index + step, lowered.length);
        index += step;
    }
    const lowerText = startMap.length === rawLower.length ? rawLower : fallbackLower;
    return { endMap, lowerText, startMap };
}

function collectExtensionTokens(rawList, targetSet) {
    for (const part of rawList.split(",")) {
        const normalized = part.replace(/^\.+/, "").trim().toLowerCase();
        if (normalized.length > 0 && normalized.length <= 32) {
            targetSet.add(normalized);
        }
    }
}

function collectMultiTokenMatchRanges(source, lowerText, nameQuery, indexMap) {
    /** @type {Array<HighlightRange>} */
    const ranges = [];
    const seenTokens = new Set();
    const tokens = nameQuery.split(" ");
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token.length === 0 || seenTokens.has(token)) {
            continue;
        }
        seenTokens.add(token);
        collectTokenMatchRanges(source, lowerText, token, ranges, indexMap);
    }
    return ranges;
}

function collectTokenMatchRanges(source, lowerText, token, targetRanges, indexMap) {
    if (!isWithinScalarLimit(token, token.length)) {
        return;
    }
    let cursor = 0;
    let collected = 0;
    /** @type {HighlightRange | null} */
    let lastRange = null;
    while (cursor < lowerText.length && collected < MAX_HIGHLIGHT_RANGES_PER_TOKEN) {
        const foundIndex = lowerText.indexOf(token, cursor);
        if (foundIndex < 0) {
            break;
        }
        const foundEnd = foundIndex + token.length;
        const rawStart = indexMap ? indexMap.startMap[foundIndex] : foundIndex;
        const rawEnd = indexMap ? indexMap.endMap[foundEnd - 1] : foundEnd;
        const snapped = snapRangeToCodePointBoundaries(source, rawStart, rawEnd);
        if (lastRange && snapped.start <= lastRange.end) {
            lastRange.end = Math.max(lastRange.end, snapped.end);
        } else {
            lastRange = snapped;
            targetRanges.push(lastRange);
            collected += 1;
        }
        cursor = foundEnd;
    }
}

function compareAsciiLower(left, right) {
    const minLength = left.length < right.length ? left.length : right.length;
    for (let index = 0; index < minLength; index += 1) {
        let leftCode = left.charCodeAt(index);
        let rightCode = right.charCodeAt(index);
        if (leftCode >= 0x41 && leftCode <= 0x5a) {
            leftCode += 32;
        }
        if (rightCode >= 0x41 && rightCode <= 0x5a) {
            rightCode += 32;
        }
        if (leftCode !== rightCode) {
            return leftCode < rightCode ? -1 : 1;
        }
    }
    return left.length < right.length ? -1 : left.length > right.length ? 1 : 0;
}

/**
 * Compares two verified printable-ASCII (`0x20..0x7E`) strings using `NATURAL_NAME_COLLATOR`-calibrated
 * weights and numeric runs without allocating, returning `null` if a numeric run exceeds ICU's chunk limit.
 * @param {string} left First printable-ASCII string.
 * @param {string} right Second printable-ASCII string.
 * @returns {number | null}
 */
function compareAsciiNatural(left, right) {
    const leftLength = left.length;
    const rightLength = right.length;
    let leftIndex = 0;
    let rightIndex = 0;
    while (leftIndex < leftLength && rightIndex < rightLength) {
        const leftCode = left.charCodeAt(leftIndex);
        const rightCode = right.charCodeAt(rightIndex);
        if (isAsciiDigitCode(leftCode) && isAsciiDigitCode(rightCode)) {
            while (leftIndex < leftLength && left.charCodeAt(leftIndex) === 0x30) {
                leftIndex += 1;
            }
            const leftSigStart = leftIndex;
            while (leftIndex < leftLength && isAsciiDigitCode(left.charCodeAt(leftIndex))) {
                leftIndex += 1;
            }
            while (rightIndex < rightLength && right.charCodeAt(rightIndex) === 0x30) {
                rightIndex += 1;
            }
            const rightSigStart = rightIndex;
            while (rightIndex < rightLength && isAsciiDigitCode(right.charCodeAt(rightIndex))) {
                rightIndex += 1;
            }
            const leftSigLength = leftIndex - leftSigStart;
            const rightSigLength = rightIndex - rightSigStart;
            if (
                leftSigLength > MAX_FAST_ASCII_SIGNIFICANT_DIGITS ||
                rightSigLength > MAX_FAST_ASCII_SIGNIFICANT_DIGITS
            ) {
                return null;
            }
            if (leftSigLength !== rightSigLength) {
                return leftSigLength < rightSigLength ? -1 : 1;
            }
            for (let offset = 0; offset < leftSigLength; offset += 1) {
                const leftDigit = left.charCodeAt(leftSigStart + offset);
                const rightDigit = right.charCodeAt(rightSigStart + offset);
                if (leftDigit !== rightDigit) {
                    return leftDigit < rightDigit ? -1 : 1;
                }
            }
            continue;
        }
        const leftWeight = ASCII_PRIMARY_WEIGHTS[leftCode];
        const rightWeight = ASCII_PRIMARY_WEIGHTS[rightCode];
        if (leftWeight !== rightWeight) {
            return leftWeight < rightWeight ? -1 : 1;
        }
        leftIndex += 1;
        rightIndex += 1;
    }
    return leftIndex === leftLength ? (rightIndex === rightLength ? 0 : -1) : 1;
}

function compareDecoratedEntries(left, right, sortBy, sortDirection, foldersFirst) {
    if (foldersFirst && left.isDir !== right.isDir) {
        return left.isDir ? -1 : 1;
    }
    const directionSign = sortDirection === "desc" ? -1 : 1;
    const primaryOrder = comparePrimarySortKey(left, right, sortBy, directionSign);
    if (primaryOrder !== 0) {
        return primaryOrder;
    }
    const nameDirection = sortBy === "name" || sortBy === "kind" ? directionSign : 1;
    const nameOrder = compareNaturalNames(left, right);
    if (nameOrder !== 0) {
        return nameDirection * nameOrder;
    }
    return compareEntryPaths(left.entry.path, right.entry.path);
}

function compareEntryPaths(rawLeftPath, rawRightPath) {
    const leftPath = typeof rawLeftPath === "string" ? rawLeftPath : "";
    const rightPath = typeof rawRightPath === "string" ? rawRightPath : "";
    return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
}

function compareNaturalNames(left, right) {
    if (isDecoratedEntryAscii(left) && isDecoratedEntryAscii(right)) {
        const fastOrder = compareAsciiNatural(left.name, right.name);
        if (fastOrder !== null) {
            return fastOrder !== 0 ? fastOrder : compareAsciiLower(left.name, right.name);
        }
    }
    const leftLower = resolveDecoratedLowerName(left);
    const rightLower = resolveDecoratedLowerName(right);
    const collated = NATURAL_NAME_COLLATOR.compare(leftLower, rightLower);
    if (collated !== 0) {
        return collated;
    }
    return leftLower < rightLower ? -1 : leftLower > rightLower ? 1 : 0;
}

function comparePrimarySortKey(left, right, sortBy, directionSign) {
    if (sortBy === "size") {
        if (left.sortSize === right.sortSize) {
            return 0;
        }
        return left.sortSize < right.sortSize ? -directionSign : directionSign;
    }
    if (sortBy === "newest" || sortBy === "oldest") {
        if (left.hasTime !== right.hasTime) {
            return left.hasTime ? -1 : 1;
        }
        if (left.hasTime && left.sortTime !== right.sortTime) {
            return left.sortTime < right.sortTime ? -directionSign : directionSign;
        }
        return 0;
    }
    if (sortBy === "kind" && left.kindKey !== right.kindKey) {
        return directionSign * (left.kindKey < right.kindKey ? -1 : 1);
    }
    return 0;
}

function computeDirectoryDisplaySubpath(entryPath, rootPath, mode) {
    if ((mode === "system" && rootPath.length === 0) || (rootPath.length > 0 && computeSearchRelativePath(entryPath, rootPath).length === 0)) {
        return "";
    }
    const parentPath = getParentPath(entryPath, mode);
    if (parentPath === null) {
        return "";
    }
    return mode === "vault" && rootPath.length === 0
        ? normalizePathForCompare(parentPath, "vault")
        : computeSearchRelativePath(parentPath, rootPath);
}

function computeRecentsDisplaySubpath(entryPath, mode, capabilities) {
    const parentPath = getParentPath(entryPath, mode);
    if (parentPath === null || parentPath.length === 0 || mode === "vault") {
        return parentPath ?? "";
    }
    const homePath = typeof capabilities?.homePath === "string" ? capabilities.homePath.trim() : "";
    const homeLabel =
        typeof capabilities?.homeLabel === "string" && capabilities.homeLabel.length > 0
            ? capabilities.homeLabel
            : "~";
    const separator =
        capabilities?.pathSeparator === "\\" || parentPath.includes("\\") ? "\\" : "/";
    if (homePath.length === 0 || !isSameOrDescendantPath(homePath, parentPath, "system", separator)) {
        return parentPath;
    }
    const relativeToHome = computeSearchRelativePath(parentPath, homePath);
    if (relativeToHome.length === 0) {
        return homeLabel;
    }
    const formattedTail = separator === "\\" ? relativeToHome.replace(/\//g, "\\") : relativeToHome;
    const joiner = homeLabel.endsWith("/") || homeLabel.endsWith("\\") ? "" : separator;
    return `${homeLabel}${joiner}${formattedTail}`;
}

/**
 * Precomputes a monomorphic sort record for one explorer entry, skipping unused keys and eager lowercasing.
 * @template {{ extension?: string, isDir?: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
 * @param {T} entry Source entry.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @returns {DecoratedSortEntry<T>}
 */
function decorateEntryForSort(entry, sortBy) {
    const isDir = Boolean(entry?.isDir);
    const name = typeof entry?.name === "string" ? entry.name : "";
    let hasTime = false;
    let sortTime = 0;
    let sortSize = 0;
    let kindKey = "";
    if (sortBy === "size") {
        sortSize =
            typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0
                ? entry.sizeBytes
                : 0;
    } else if (sortBy === "newest" || sortBy === "oldest") {
        if (typeof entry.modifiedAtMs === "number" && Number.isFinite(entry.modifiedAtMs)) {
            hasTime = true;
            sortTime = entry.modifiedAtMs;
        }
    } else if (sortBy === "kind") {
        const extension = resolveLowercaseExtension(entry);
        kindKey = `${isDir ? "folder" : classifyExtensionCategory(extension)}:${extension}`;
    }
    return {
        asciiState: -1,
        entry,
        hasTime,
        isDir,
        kindKey,
        lowerName: null,
        name,
        sortSize,
        sortTime,
    };
}

function isAsciiDigitCode(code) {
    return code >= 0x30 && code <= 0x39;
}

function isCleanPrefixedPath(entryPath, prefix, mode) {
    if (!entryPath.startsWith(prefix) || entryPath.includes("//")) {
        return false;
    }
    if (mode === "system" && entryPath.includes("\\")) {
        return false;
    }
    const lastCode = entryPath.charCodeAt(entryPath.length - 1);
    if (lastCode === 0x2f || lastCode <= 0x20) {
        return false;
    }
    return lastCode < 0x80 || entryPath.trimEnd() === entryPath;
}

function isDecoratedEntryAscii(record) {
    if (record.asciiState !== -1) {
        return record.asciiState === 1;
    }
    const ascii = isPrintableAscii(record.name);
    record.asciiState = ascii ? 1 : 0;
    return ascii;
}

function isPrintableAscii(text) {
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x20 || code > 0x7e) {
            return false;
        }
    }
    return true;
}

function mergeAndCapHighlightRanges(ranges, maxSpans) {
    if (ranges.length === 0) {
        return [];
    }
    ranges.sort((left, right) => left.start - right.start || left.end - right.end);
    /** @type {Array<HighlightRange>} */
    const merged = [{ end: ranges[0].end, start: ranges[0].start }];
    for (let index = 1; index < ranges.length; index += 1) {
        const current = ranges[index];
        const previous = merged[merged.length - 1];
        if (current.start <= previous.end) {
            previous.end = Math.max(previous.end, current.end);
            continue;
        }
        if (merged.length >= maxSpans) {
            break;
        }
        merged.push({ end: current.end, start: current.start });
    }
    return merged;
}

function resolveCachedSearchRoot(rootPath) {
    if (rootPath === cachedSearchRootRaw) {
        return;
    }
    cachedSearchRootRaw = rootPath;
    cachedSearchRootMode = rootPath.startsWith("/") || WINDOWS_DRIVE_PATTERN.test(rootPath) ? "system" : "vault";
    cachedSearchRootNormalized = normalizePathForCompare(rootPath, cachedSearchRootMode);
    cachedSearchRootIsWindows =
        cachedSearchRootMode === "system" && WINDOWS_DRIVE_PREFIX_PATTERN.test(cachedSearchRootNormalized);
    cachedSearchRootPrefix =
        cachedSearchRootNormalized.length === 0
            ? ""
            : cachedSearchRootNormalized.endsWith("/")
              ? cachedSearchRootNormalized
              : `${cachedSearchRootNormalized}/`;
}

function resolveDecoratedLowerName(record) {
    if (record.lowerName === null) {
        record.lowerName = record.name.toLowerCase();
    }
    return record.lowerName;
}

function resolveEntryPathMode(entryPath, capabilities) {
    if (capabilities?.mode === "system" || capabilities?.mode === "vault") {
        return capabilities.mode;
    }
    return resolvePathMode(entryPath);
}

function resolveHighlightNameQuery(rawQuery) {
    if (
        rawQuery &&
        typeof rawQuery === "object" &&
        typeof (/** @type {{ nameQuery?: unknown }} */ (rawQuery)).nameQuery === "string"
    ) {
        return /** @type {{ nameQuery: string }} */ (rawQuery).nameQuery;
    }
    if (typeof rawQuery !== "string" || rawQuery.length === 0) {
        return "";
    }
    if (rawQuery === cachedHighlightRawQuery) {
        return cachedHighlightNameQuery;
    }
    const parsedNameQuery = parseSearchQuery(rawQuery).nameQuery;
    cachedHighlightRawQuery = rawQuery;
    cachedHighlightNameQuery = parsedNameQuery;
    return parsedNameQuery;
}

function snapRangeToCodePointBoundaries(source, start, end) {
    let snappedStart = start;
    let snappedEnd = end;
    if (snappedStart > 0 && snappedStart < source.length) {
        const startCode = source.charCodeAt(snappedStart);
        const previousCode = source.charCodeAt(snappedStart - 1);
        if (startCode >= 0xdc00 && startCode <= 0xdfff && previousCode >= 0xd800 && previousCode <= 0xdbff) {
            snappedStart -= 1;
        }
    }
    if (snappedEnd > 0 && snappedEnd < source.length) {
        const endPreviousCode = source.charCodeAt(snappedEnd - 1);
        const endCode = source.charCodeAt(snappedEnd);
        if (endPreviousCode >= 0xd800 && endPreviousCode <= 0xdbff && endCode >= 0xdc00 && endCode <= 0xdfff) {
            snappedEnd += 1;
        }
    }
    return { end: snappedEnd, start: snappedStart };
}

/** @template T @typedef {{ asciiState: -1 | 0 | 1, entry: T, hasTime: boolean, isDir: boolean, kindKey: string, lowerName: string | null, name: string, sortSize: number, sortTime: number }} DecoratedSortEntry */
/** @typedef {{ end: number, start: number }} HighlightRange */
/** @typedef {{ match: boolean, text: string }} HighlightSegment */
/** @typedef {{ endMap: Array<number>, lowerText: string, startMap: Array<number> }} LowercaseIndexMap */
/** @typedef {{ extensionSet?: ReadonlySet<string>, extensions: Array<string>, nameQuery: string, raw: string }} ParsedSearchQuery */
