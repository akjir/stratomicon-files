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
    extractBasename,
    extractLocationTitle,
    extractLowercaseExtension,
    getLocationPath,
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
const INTERNAL_SORT_FIELDS = new Set(["name", "kind", "newest", "oldest", "size"]);
const INTERNAL_VIEW_MODES = new Set(["list", "grid", "columns"]);
const MAX_ERROR_LENGTH = 240;
const MAX_PINNED_LIST = 64;
const MAX_QUERY_LENGTH = 160;
const VIDEO_EXTENSIONS = Object.freeze(new Set(["avi", "mkv", "mov", "mp4", "webm"]));
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;
const WINDOWS_SYSTEM_ROOT_PATTERN = /^[A-Za-z]:[\\/]/;

export const OPTION_FOLDERS_FIRST = "folders_first";
export const OPTION_HIDDEN_PLACES = "hidden_places";
export const OPTION_PINNED_PATHS = "pinned_paths";
export const OPTION_SHOW_HIDDEN = "show_hidden";
export const OPTION_SORT_BY = "sort_by";
export const OPTION_START_SPLIT = "start_split";
export const OPTION_VIEW_MODE = "view_mode";
export const PLUGIN_ID = "stratomicon-files";
export const VALID_SORT_FIELDS = createReadonlyStringSet(INTERNAL_SORT_FIELDS);
export const VALID_VIEW_MODES = createReadonlyStringSet(INTERNAL_VIEW_MODES);
export const VIEWPORT_ID = "stratomicon-files:files-browser";

export {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    expandHomeShorthand,
    extractBasename,
    extractLocationTitle,
    extractLowercaseExtension,
    getLocationPath,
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
 * Creates a deep defensive copy of `ExplorerTabState` for split-tab cloning and rollback snapshots.
 * @param {Record<string, unknown> | null | undefined} rawState Source tab state.
 * @returns {ExplorerTabState}
 */
export function cloneExplorerTabState(rawState) {
    const source = rawState && typeof rawState === "object" ? rawState : null;
    const expandedDirs =
        source?.expandedDirs instanceof Set ? new Set(source.expandedDirs) : new Set();
    const rawViewMode = typeof source?.viewMode === "string" ? source.viewMode : null;
    return {
        expandedDirs,
        searchOpen: Boolean(source?.searchOpen),
        searchQuery: typeof source?.searchQuery === "string" ? source.searchQuery : "",
        viewMode:
            rawViewMode && INTERNAL_VIEW_MODES.has(rawViewMode)
                ? /** @type {"columns" | "grid" | "list"} */ (rawViewMode)
                : null,
    };
}

/**
 * Normalizes a directory, recents, or trash location into a `STRAT-UIKIT` `UiWorkspaceLocation`.
 * @param {{ data?: { path?: string } | null, icon?: string | null, key?: string, kind?: string, path?: string, title?: string, tooltip?: string } | null | undefined} rawLocation Candidate location descriptor.
 * @param {string} [homeLabel] Fallback root label.
 * @returns {UiWorkspaceLocation}
 */
export function createExplorerLocation(rawLocation, homeLabel = "Vault") {
    const kind =
        rawLocation?.kind === "recents" || rawLocation?.kind === "trash"
            ? rawLocation.kind
            : "directory";
    const path = kind === "directory" ? getLocationPath(rawLocation) : "";
    const key = kind === "directory" ? path : kind;
    const title =
        typeof rawLocation?.title === "string" && rawLocation.title.length > 0
            ? rawLocation.title
            : extractLocationTitle({ kind, path }, homeLabel);
    const tooltip =
        typeof rawLocation?.tooltip === "string" && rawLocation.tooltip.length > 0
            ? rawLocation.tooltip
            : path || title;
    const icon =
        typeof rawLocation?.icon === "string" && rawLocation.icon.length > 0
            ? rawLocation.icon
            : null;
    return {
        data: { path },
        icon,
        key,
        kind,
        title,
        tooltip,
    };
}

/**
 * Creates initial plugin-owned tab state stored inside `UiWorkspaceTab.state`.
 * @returns {ExplorerTabState}
 */
export function createExplorerTabState() {
    return {
        expandedDirs: new Set(),
        searchOpen: false,
        searchQuery: "",
        viewMode: null,
    };
}

/**
 * Returns the typed plugin-owned `ExplorerTabState` on `tab.state`, initializing if missing.
 * @param {UiWorkspaceTab | null | undefined} tab Workspace tab record.
 * @returns {ExplorerTabState}
 */
export function getExplorerTabState(tab) {
    if (!tab || typeof tab !== "object") {
        return createExplorerTabState();
    }
    const existing = tab.state;
    if (
        existing &&
        typeof existing === "object" &&
        existing.expandedDirs instanceof Set &&
        typeof existing.searchOpen === "boolean" &&
        typeof existing.searchQuery === "string"
    ) {
        return /** @type {ExplorerTabState} */ (existing);
    }
    const normalized = cloneExplorerTabState(existing);
    tab.state = normalized;
    return normalized;
}

/**
 * Reads the remembered focused entry path from `splitWorkspace.getHistoryState(workspace, paneId)`.
 * @param {Readonly<StratomiconUiSplitWorkspaceApi>} splitWorkspace Host split-workspace API.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {string | null}
 */
export function getTabFocusPath(splitWorkspace, workspace, paneId) {
    const stored = splitWorkspace.getHistoryState(workspace, paneId);
    return typeof stored === "string" && stored.length > 0 ? stored : null;
}

/**
 * Stores the focused entry path in `splitWorkspace.setHistoryState(workspace, paneId, ...)`.
 * @param {Readonly<StratomiconUiSplitWorkspaceApi>} splitWorkspace Host split-workspace API.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {string | null} focusPath Focused item path to remember, or `null` to clear.
 */
export function setTabFocusPath(splitWorkspace, workspace, paneId, focusPath) {
    splitWorkspace.setHistoryState(
        workspace,
        paneId,
        typeof focusPath === "string" && focusPath.length > 0 ? focusPath : null
    );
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
    if (Number.isNaN(date.getTime())) {
        return "Unavailable";
    }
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
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    const safeNowMs = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
    let now = new Date(safeNowMs);
    if (Number.isNaN(now.getTime())) {
        now = new Date();
    }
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
    const extension = resolveLowercaseExtension(entry);
    const upper = extension.toUpperCase();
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
    const count = Math.floor(childCount);
    if (count === 0) {
        return "Empty";
    }
    return count === 1 ? "1 item" : `${count} items`;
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
    const cleaned = stripControlCharacters(rawMessage.trim(), MAX_ERROR_LENGTH).trim();
    if (cleaned.length > 0) {
        return cleaned;
    }
    return "Stratomicon files operation failed.";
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
    if (typeof rawSort === "string" && INTERNAL_SORT_FIELDS.has(rawSort)) {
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
    if (typeof rawMode === "string" && INTERNAL_VIEW_MODES.has(rawMode)) {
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
 * Returns a new deterministically sorted copy of `entries` respecting `sortBy` and `foldersFirst`.
 * Precomputes sort keys once per entry (`O(N)`) before sorting to avoid repeated allocations.
 * @template {{ extension?: string, isDir: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
 * @param {ReadonlyArray<T>} entries Input directory entries.
 * @param {{ foldersFirst?: boolean, sortBy?: string }} [options] Sort options.
 * @returns {Array<T>}
 */
export function sortEntries(entries, options = {}) {
    if (entries.length <= 1) {
        return [...entries];
    }
    const foldersFirst = options.foldersFirst !== false;
    const sortBy = normalizeSortField(options.sortBy);
    const decorated = new Array(entries.length);
    for (let index = 0; index < entries.length; index += 1) {
        decorated[index] = decorateEntryForSort(entries[index], sortBy);
    }
    decorated.sort((left, right) => compareDecoratedEntries(left, right, sortBy, foldersFirst));
    const sorted = new Array(decorated.length);
    for (let index = 0; index < decorated.length; index += 1) {
        sorted[index] = decorated[index].entry;
    }
    return sorted;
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
 * Compares two pre-decorated sort records using `sortBy`, `foldersFirst`, and deterministic tie-breakers.
 * @template {{ isDir: boolean, path: string }} T
 * @param {DecoratedSortEntry<T>} left Left sort record.
 * @param {DecoratedSortEntry<T>} right Right sort record.
 * @param {"kind" | "name" | "newest" | "oldest" | "size"} sortBy Active sort field.
 * @param {boolean} foldersFirst Whether folders always precede files.
 * @returns {number}
 */
function compareDecoratedEntries(left, right, sortBy, foldersFirst) {
    if (foldersFirst && left.entry.isDir !== right.entry.isDir) {
        return left.entry.isDir ? -1 : 1;
    }
    if (sortBy === "size" && right.sortSize !== left.sortSize) {
        return right.sortSize - left.sortSize;
    }
    if (sortBy === "newest" || sortBy === "oldest") {
        if (left.hasTime !== right.hasTime) {
            return left.hasTime ? -1 : 1;
        }
        if (left.hasTime && left.sortTime !== right.sortTime) {
            return sortBy === "newest" ? right.sortTime - left.sortTime : left.sortTime - right.sortTime;
        }
    }
    if (sortBy === "kind" && left.kindKey !== right.kindKey) {
        return left.kindKey < right.kindKey ? -1 : 1;
    }
    if (left.lowerName !== right.lowerName) {
        return left.lowerName < right.lowerName ? -1 : 1;
    }
    const leftPath = typeof left.entry.path === "string" ? left.entry.path : "";
    const rightPath = typeof right.entry.path === "string" ? right.entry.path : "";
    return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
}

/**
 * Computes the search-relative portion of `entryPath` after stripping an optional `rootPath` ancestor prefix.
 * @param {string} entryPath Candidate entry path.
 * @param {string} rootPath Active search root directory path.
 * @returns {string}
 */
function computeSearchRelativePath(entryPath, rootPath) {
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
function createReadonlyStringSet(sourceSet) {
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
 * Precomputes a monomorphic sort record for one explorer entry.
 * @template {{ extension?: string, isDir: boolean, modifiedAtMs?: number | null, name: string, path: string, sizeBytes?: number }} T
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
        kindKey,
        lowerName: typeof entry.name === "string" ? entry.name.toLowerCase() : "",
        sortSize,
        sortTime: hasTime ? /** @type {number} */ (entry.modifiedAtMs) : 0,
    };
}

/**
 * Formats a `Date` as compact `M/D/YY` with zero-padded two-digit year (`12/4/26`, `1/5/05`).
 * @param {Date} date Date instance.
 * @returns {string}
 */
function formatShortDate(date) {
    const yearShort = String(Math.abs(date.getFullYear()) % 100).padStart(2, "0");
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
    if (typeof entry?.extension === "string") {
        const cleaned = entry.extension.replace(/^\.+/, "").toLowerCase();
        if (cleaned.length > 0) {
            return cleaned;
        }
    }
    return typeof entry?.name === "string" ? extractLowercaseExtension(entry.name) : "";
}

/**
 * Strips a Windows drive-path `normalizedRoot` prefix from `normalizedEntry` case-insensitively by segments.
 * @param {string} normalizedEntry Forward-slash normalized entry path.
 * @param {string} normalizedRoot Forward-slash normalized root path.
 * @returns {string}
 */
function stripCaseInsensitivePrefix(normalizedEntry, normalizedRoot) {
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
 *   kindKey: string,
 *   lowerName: string,
 *   sortSize: number,
 *   sortTime: number,
 * }} DecoratedSortEntry
 */

/**
 * @typedef {{
 *   extensions: Array<string>,
 *   nameQuery: string,
 *   raw: string,
 * }} ParsedSearchQuery
 */

/**
 * @typedef {{
 *   expandedDirs: Set<string>,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   viewMode: "columns" | "grid" | "list" | null,
 * }} ExplorerTabState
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
