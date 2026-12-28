// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure file-category classification, natural five-mode directional sorting,
 * search query parsing/filtering, display subpath formatting, and zero-regex
 * highlight segmentation for `stratomicon-files`.
 */

import {
    extractLowercaseExtension,
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    isWithinScalarLimit,
    normalizePathForCompare,
    stripControlCharacters,
} from "./file_browser_paths.js";

const ARCHIVE_EXTENSIONS = Object.freeze(new Set(["7z", "bz2", "gz", "nomp", "rar", "tar", "xz", "zip"]));
const AUDIO_EXTENSIONS = Object.freeze(new Set(["aac", "flac", "m4a", "mp3", "ogg", "opus", "wav"]));
const CODE_EXTENSIONS = Object.freeze(
    new Set([
        "c", "cc", "cpp", "css", "go", "h", "hpp", "html", "java", "js", "json", "jsx",
        "kt", "mjs", "py", "qml", "rs", "sh", "sql", "toml", "ts", "tsx", "xml", "yaml", "yml",
    ])
);
const DOCUMENT_EXTENSIONS = Object.freeze(
    new Set([
        "csv", "doc", "docx", "epub", "md", "odp", "ods", "odt", "ppt", "pptx", "rtf", "txt",
        "xls", "xlsx",
    ])
);
const IMAGE_EXTENSIONS = Object.freeze(
    new Set([
        "avif", "bmp", "gif", "heic", "heif", "ico", "jpeg", "jpg", "jxl", "kra", "png", "psd",
        "svg", "tif", "tiff", "webp", "xcf",
    ])
);
const INTERNAL_SORT_DIRECTIONS = new Set(["asc", "desc"]);
const INTERNAL_SORT_FIELDS = new Set(["name", "kind", "newest", "oldest", "size"]);
const MAX_HIGHLIGHT_RANGES_PER_TOKEN = 256;
const MAX_HIGHLIGHT_SPANS = 64;
const MAX_QUERY_LENGTH = 160;
const NATURAL_NAME_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const VIDEO_EXTENSIONS = Object.freeze(
    new Set(["3gp", "avi", "flv", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "ogv", "webm", "wmv"])
);
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;
const WINDOWS_SYSTEM_ROOT_PATTERN = /^[A-Za-z]:[\\/]/;

export const VALID_SORT_DIRECTIONS = createReadonlyStringSet(INTERNAL_SORT_DIRECTIONS);
export const VALID_SORT_FIELDS = createReadonlyStringSet(INTERNAL_SORT_FIELDS);

/**
 * Classifies an explorer entry into a canonical file-type category for icons and SVG placeholders.
 * @param {{ extension?: string, isDir?: boolean, name?: string }} entry Explorer entry.
 * @returns {"archive" | "audio" | "code" | "document" | "folder" | "generic" | "image" | "nom" | "pdf" | "video"}
 */
export function classifyFileCategory(entry) {
    if (entry?.isDir) {
        return "folder";
    }
    const extension = resolveLowercaseExtension(entry);
    if (extension === "nom") {
        return "nom";
    }
    if (extension === "pdf") {
        return "pdf";
    }
    if (IMAGE_EXTENSIONS.has(extension)) {
        return "image";
    }
    if (ARCHIVE_EXTENSIONS.has(extension)) {
        return "archive";
    }
    if (AUDIO_EXTENSIONS.has(extension)) {
        return "audio";
    }
    if (VIDEO_EXTENSIONS.has(extension)) {
        return "video";
    }
    if (CODE_EXTENSIONS.has(extension)) {
        return "code";
    }
    if (DOCUMENT_EXTENSIONS.has(extension)) {
        return "document";
    }
    return "generic";
}

/**
 * Computes a concise display parent subpath for directory search results and Recents rows.
 * @param {{ path?: string } | null | undefined} entry Explorer entry.
 * @param {{ data?: { path?: string } | null, key?: string, kind?: string, path?: string } | null | undefined} location Active location.
 * @param {{ homeLabel?: string, homePath?: string, mode?: "system" | "vault", pathSeparator?: "/" | "\\" } | null | undefined} [capabilities] Adapter capabilities.
 * @returns {string}
 */
export function computeEntryDisplaySubpath(entry, location, capabilities) {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) {
        return "";
    }
    if (!location || typeof location !== "object") {
        return "";
    }
    const mode = resolvePathMode(entry.path, capabilities);
    if (location.kind === "directory") {
        return computeDirectoryDisplaySubpath(entry.path, getLocationPath(location), mode);
    }
    if (location.kind === "recents") {
        return computeRecentsDisplaySubpath(entry.path, mode, capabilities);
    }
    return "";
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
    const mode = rootPath.startsWith("/") || WINDOWS_SYSTEM_ROOT_PATTERN.test(rootPath) ? "system" : "vault";
    const normalizedRoot = normalizePathForCompare(rootPath, mode);
    const normalizedEntry = normalizePathForCompare(entryPath, mode);
    if (normalizedRoot.length === 0) {
        return normalizedEntry;
    }
    if (mode === "system" && WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedRoot)) {
        return stripCaseInsensitivePrefix(normalizedEntry, normalizedRoot);
    }
    if (normalizedEntry === normalizedRoot) {
        return "";
    }
    const prefix = normalizedRoot.endsWith("/") ? normalizedRoot : `${normalizedRoot}/`;
    if (normalizedEntry.startsWith(prefix)) {
        return normalizedEntry.slice(prefix.length);
    }
    return normalizedEntry;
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
        if (!parsedQuery.extensions.includes(extension)) {
            return false;
        }
    }
    if (parsedQuery.nameQuery.length > 0) {
        const nameLower = typeof entry.name === "string" ? entry.name.toLowerCase() : "";
        if (nameLower.includes(parsedQuery.nameQuery)) {
            return true;
        }
        const relativePath = computeSearchRelativePath(entry.path, rootPath);
        return relativePath.toLowerCase().includes(parsedQuery.nameQuery);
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
 * Guarantees concatenated segment `.text` equals `String(text ?? "")` verbatim and caps matched spans.
 * @param {unknown} text Candidate display string.
 * @param {unknown} rawQuery Raw or pre-parsed search query string.
 * @returns {Array<HighlightSegment>}
 */
export function splitHighlightSegments(text, rawQuery) {
    const source = typeof text === "string" ? text : String(text ?? "");
    if (source.length === 0) {
        return [];
    }
    const nameQuery = parseSearchQuery(rawQuery).nameQuery;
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

/**
 * Appends `count` copies of `[sourceStart, sourceEnd)` to lower-to-source bound arrays.
 * @param {Array<number>} startMap Lower-to-source start index table.
 * @param {Array<number>} endMap Lower-to-source exclusive end index table.
 * @param {number} sourceStart Inclusive source UTF-16 start index.
 * @param {number} sourceEnd Exclusive source UTF-16 end index.
 * @param {number} count Expanded lowercase UTF-16 code-unit count.
 */
function appendMappedBounds(startMap, endMap, sourceStart, sourceEnd, count) {
    for (let step = 0; step < count; step += 1) {
        startMap.push(sourceStart);
        endMap.push(sourceEnd);
    }
}

/**
 * Converts sorted, disjoint `[start, end)` ranges into contiguous highlight segments covering `source`.
 * @param {string} source Original source text.
 * @param {ReadonlyArray<HighlightRange>} ranges Merged, capped match ranges.
 * @returns {Array<HighlightSegment>}
 */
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
 * Collects match ranges across unique whitespace-separated tokens of `nameQuery`.
 * @param {string} source Original source text.
 * @param {string} lowerText Lowercased searchable text.
 * @param {string} nameQuery Normalized lowercase name query containing spaces.
 * @param {LowercaseIndexMap | null} indexMap Optional lower-to-source span map.
 * @returns {Array<HighlightRange>}
 */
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

/**
 * Collects bounded, non-overlapping substring match ranges for one well-formed lowercase token.
 * @param {string} source Original source text.
 * @param {string} lowerText Lowercased searchable text.
 * @param {string} token Non-empty lowercase search token.
 * @param {Array<HighlightRange>} targetRanges Destination range array.
 * @param {LowercaseIndexMap | null} indexMap Optional lower-to-source span map.
 */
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

/**
 * Compares two pre-decorated sort records using `sortBy`, `sortDirection`, `foldersFirst`, and tie-breakers.
 * @template {{ isDir?: boolean, path: string }} T
 * @param {DecoratedSortEntry<T>} left Left sort record.
 * @param {DecoratedSortEntry<T>} right Right sort record.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @param {"asc" | "desc"} sortDirection Active sort direction.
 * @param {boolean} foldersFirst Whether folders always precede files.
 * @returns {number}
 */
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

/**
 * Compares two entry paths lexicographically as a deterministic final tie-breaker.
 * @param {unknown} rawLeftPath Left entry path.
 * @param {unknown} rawRightPath Right entry path.
 * @returns {number}
 */
function compareEntryPaths(rawLeftPath, rawRightPath) {
    const leftPath = typeof rawLeftPath === "string" ? rawLeftPath : "";
    const rightPath = typeof rawRightPath === "string" ? rawRightPath : "";
    return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
}

/**
 * Compares two decorated entries using natural alphanumeric collation with `lowerName` fallback.
 * @template T
 * @param {DecoratedSortEntry<T>} left Left sort record.
 * @param {DecoratedSortEntry<T>} right Right sort record.
 * @returns {number}
 */
function compareNaturalNames(left, right) {
    const collated = NATURAL_NAME_COLLATOR.compare(left.lowerName, right.lowerName);
    if (collated !== 0) {
        return collated;
    }
    return left.lowerName < right.lowerName ? -1 : left.lowerName > right.lowerName ? 1 : 0;
}

/**
 * Compares the primary sort key for `size`, `newest`, `oldest`, and `kind` modes.
 * @template T
 * @param {DecoratedSortEntry<T>} left Left sort record.
 * @param {DecoratedSortEntry<T>} right Right sort record.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @param {1 | -1} directionSign `1` for ascending, `-1` for descending.
 * @returns {number}
 */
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

/**
 * Computes the parent directory subpath relative to an active directory `rootPath`.
 * @param {string} entryPath Entry path.
 * @param {string} rootPath Active directory location path.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {string}
 */
function computeDirectoryDisplaySubpath(entryPath, rootPath, mode) {
    if (mode === "system" && rootPath.length === 0) {
        return "";
    }
    if (rootPath.length > 0 && computeSearchRelativePath(entryPath, rootPath).length === 0) {
        return "";
    }
    const parentPath = getParentPath(entryPath, mode);
    if (parentPath === null) {
        return "";
    }
    if (mode === "vault" && rootPath.length === 0) {
        return normalizePathForCompare(parentPath, "vault");
    }
    return computeSearchRelativePath(parentPath, rootPath);
}

/**
 * Computes the display parent directory path for a Recents entry, collapsing `homePath` in system mode.
 * @param {string} entryPath Entry path.
 * @param {"system" | "vault"} mode Path mode.
 * @param {{ homeLabel?: string, homePath?: string, pathSeparator?: "/" | "\\" } | null | undefined} capabilities Adapter capabilities.
 * @returns {string}
 */
function computeRecentsDisplaySubpath(entryPath, mode, capabilities) {
    const parentPath = getParentPath(entryPath, mode);
    if (parentPath === null || parentPath.length === 0) {
        return "";
    }
    if (mode === "vault") {
        return parentPath;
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
 * Precomputes a monomorphic sort record for one explorer entry.
 * @template {{ extension?: string, isDir?: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
 * @param {T} entry Source entry.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @returns {DecoratedSortEntry<T>}
 */
function decorateEntryForSort(entry, sortBy) {
    const hasTime = typeof entry.modifiedAtMs === "number" && Number.isFinite(entry.modifiedAtMs);
    const sortSize =
        typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0
            ? entry.sizeBytes
            : 0;
    const kindKey =
        sortBy === "kind" ? `${classifyFileCategory(entry)}:${resolveLowercaseExtension(entry)}` : "";
    return {
        entry,
        hasTime,
        isDir: Boolean(entry?.isDir),
        kindKey,
        lowerName: typeof entry.name === "string" ? entry.name.toLowerCase() : "",
        sortSize,
        sortTime: hasTime ? /** @type {number} */ (entry.modifiedAtMs) : 0,
    };
}

/**
 * Sorts raw match ranges, merges overlapping or adjacent intervals, and caps output to `maxSpans`.
 * @param {Array<HighlightRange>} ranges Unsorted match ranges.
 * @param {number} maxSpans Maximum number of merged highlight spans.
 * @returns {Array<HighlightRange>}
 */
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

/**
 * Resolves the active path mode (`"system"` or `"vault"`) from capabilities or path syntax.
 * @param {string} entryPath Candidate entry path.
 * @param {{ mode?: "system" | "vault" } | null | undefined} capabilities Optional adapter capabilities.
 * @returns {"system" | "vault"}
 */
function resolvePathMode(entryPath, capabilities) {
    if (capabilities?.mode === "system" || capabilities?.mode === "vault") {
        return capabilities.mode;
    }
    return entryPath.startsWith("/") || WINDOWS_SYSTEM_ROOT_PATTERN.test(entryPath) ? "system" : "vault";
}

/**
 * Expands `[start, end)` to whole UTF-16 surrogate pair boundaries inside `source`.
 * @param {string} source Original source string.
 * @param {number} start Inclusive start UTF-16 code-unit index.
 * @param {number} end Exclusive end UTF-16 code-unit index.
 * @returns {HighlightRange}
 */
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

/**
 * Strips a Windows drive-path `normalizedRoot` prefix from `normalizedEntry` case-insensitively by segments.
 * @param {string} normalizedEntry Forward-slash normalized entry path.
 * @param {string} normalizedRoot Forward-slash normalized root path.
 * @returns {string}
 */
function stripCaseInsensitivePrefix(normalizedEntry, normalizedRoot) {
    if (!WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedEntry)) {
        return normalizedEntry;
    }
    const rootParts = normalizedRoot.split("/").filter(Boolean);
    const entryParts = normalizedEntry.split("/").filter(Boolean);
    if (entryParts.length < rootParts.length) {
        return normalizedEntry;
    }
    for (let index = 0; index < rootParts.length; index += 1) {
        if (entryParts[index].toLowerCase() !== rootParts[index].toLowerCase()) {
            return normalizedEntry;
        }
    }
    return entryParts.slice(rootParts.length).join("/");
}

/**
 * @template T
 * @typedef {{
 *   entry: T,
 *   hasTime: boolean,
 *   isDir: boolean,
 *   kindKey: string,
 *   lowerName: string,
 *   sortSize: number,
 *   sortTime: number,
 * }} DecoratedSortEntry
 */

/**
 * @typedef {{
 *   end: number,
 *   start: number,
 * }} HighlightRange
 */

/**
 * @typedef {{
 *   match: boolean,
 *   text: string,
 * }} HighlightSegment
 */

/**
 * @typedef {{
 *   endMap: Array<number>,
 *   lowerText: string,
 *   startMap: Array<number>,
 * }} LowercaseIndexMap
 */

/**
 * @typedef {{
 *   extensions: Array<string>,
 *   nameQuery: string,
 *   raw: string,
 * }} ParsedSearchQuery
 */
