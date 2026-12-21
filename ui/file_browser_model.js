// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Explorer location/tab-state helpers, config normalization, selection byte summaries,
 * human-readable formatters, and explicit re-exports of path and sort helpers for `stratomicon-files`.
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
    isWithinScalarLimit,
    joinDirectoryPath,
    normalizePathCompareKey,
    normalizePathForCompare,
    resolveImmediateChildPath,
    stripControlCharacters,
} from "./file_browser_paths.js";
import {
    classifyFileCategory,
    computeEntryDisplaySubpath,
    computeSearchRelativePath,
    createReadonlyStringSet,
    defaultSortDirectionForField,
    matchesSearchFilter,
    normalizeSortDirection,
    normalizeSortField,
    parseSearchQuery,
    resolveLowercaseExtension,
    sortEntries,
    splitHighlightSegments,
    toggleSortDirection,
    VALID_SORT_DIRECTIONS,
    VALID_SORT_FIELDS,
} from "./file_browser_sort.js";

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const INTERNAL_VIEW_MODES = new Set(["list", "grid", "columns"]);
const MAX_CONFIG_PATH_SCALARS = 512;
const MAX_ERROR_LENGTH = 240;
const MAX_PINNED_LIST = 64;

export const OPTION_FOLDERS_FIRST = "folders_first";
export const OPTION_HIDDEN_PLACES = "hidden_places";
export const OPTION_PINNED_PATHS = "pinned_paths";
export const OPTION_RESTORE_SESSION = "restore_session";
export const OPTION_SESSION_LEFT_PATH = "session_left_path";
export const OPTION_SESSION_RIGHT_PATH = "session_right_path";
export const OPTION_SESSION_SPLIT = "session_split";
export const OPTION_SHOW_HIDDEN = "show_hidden";
export const OPTION_SORT_BY = "sort_by";
export const OPTION_SORT_DIRECTION = "sort_direction";
export const OPTION_START_SPLIT = "start_split";
export const OPTION_VIEW_MODE = "view_mode";
export const PLUGIN_ID = "stratomicon-files";
export const VALID_VIEW_MODES = createReadonlyStringSet(INTERNAL_VIEW_MODES);
export const VIEWPORT_ID = "stratomicon-files:files-browser";

export {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    classifyFileCategory,
    computeEntryDisplaySubpath,
    computeSearchRelativePath,
    defaultSortDirectionForField,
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
    isWithinScalarLimit,
    joinDirectoryPath,
    matchesSearchFilter,
    normalizePathCompareKey,
    normalizePathForCompare,
    normalizeSortDirection,
    normalizeSortField,
    parseSearchQuery,
    resolveImmediateChildPath,
    sortEntries,
    splitHighlightSegments,
    stripControlCharacters,
    toggleSortDirection,
    VALID_SORT_DIRECTIONS,
    VALID_SORT_FIELDS,
};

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
 * Aggregates file count, folder count, and total file byte size across selected entries.
 * Ignores directory sizes and non-finite, negative, or non-numeric `sizeBytes`.
 * @param {Iterable<{ isDir?: boolean, sizeBytes?: unknown }> | null | undefined} entries Selected explorer entries.
 * @returns {{ fileCount: number, folderCount: number, totalBytes: number }}
 */
export function computeSelectionByteSummary(entries) {
    let fileCount = 0;
    let folderCount = 0;
    let totalBytes = 0;
    if (!entries || typeof entries !== "object" || typeof entries[Symbol.iterator] !== "function") {
        return { fileCount, folderCount, totalBytes };
    }
    for (const entry of entries) {
        if (!entry || typeof entry !== "object") {
            continue;
        }
        if (entry.isDir) {
            folderCount += 1;
            continue;
        }
        fileCount += 1;
        if (typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0) {
            totalBytes += entry.sizeBytes;
        }
    }
    return { fileCount, folderCount, totalBytes };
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
        typeof existing.searchQuery === "string" &&
        (existing.viewMode === null ||
            (typeof existing.viewMode === "string" && INTERNAL_VIEW_MODES.has(existing.viewMode)))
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
        restoreSession: false,
        sessionLeftPath: null,
        sessionRightPath: null,
        sessionSplit: false,
        showHidden: false,
        sortBy: "name",
        sortDirection: "asc",
        startSplit: false,
        viewMode: "list",
    };
    if (typeof rawConfig !== "object" || rawConfig === null || Array.isArray(rawConfig)) {
        return defaults;
    }
    const record = /** @type {Record<string, unknown>} */ (rawConfig);
    const sortBy = normalizeSortField(readOwnValue(record, OPTION_SORT_BY));
    return {
        foldersFirst: readOwnBool(record, OPTION_FOLDERS_FIRST, true),
        hiddenPlaces: readOwnSafePathList(record, OPTION_HIDDEN_PLACES),
        pinnedPaths: readOwnSafePathList(record, OPTION_PINNED_PATHS),
        restoreSession: readOwnBool(record, OPTION_RESTORE_SESSION, false),
        sessionLeftPath: readOwnSafeSessionPath(record, OPTION_SESSION_LEFT_PATH),
        sessionRightPath: readOwnSafeSessionPath(record, OPTION_SESSION_RIGHT_PATH),
        sessionSplit: readOwnBool(record, OPTION_SESSION_SPLIT, false),
        showHidden: readOwnBool(record, OPTION_SHOW_HIDDEN, false),
        sortBy,
        sortDirection: normalizeSortDirection(readOwnValue(record, OPTION_SORT_DIRECTION), sortBy),
        startSplit: readOwnBool(record, OPTION_START_SPLIT, false),
        viewMode: normalizeViewMode(readOwnValue(record, OPTION_VIEW_MODE)),
    };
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
 * Reads a bounded array of safe vault or system paths from `record`, accepting both arrays
 * and single-string `STRAT-CONFIG 0.8.0` list projections.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @returns {Array<string>}
 */
function readOwnSafePathList(record, key) {
    const raw = readOwnValue(record, key);
    const items = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
    if (!items) {
        return [];
    }
    const result = [];
    const seen = new Set();
    const limit = Math.min(items.length, MAX_PINNED_LIST);
    for (let index = 0; index < limit; index += 1) {
        const item = items[index];
        if (typeof item !== "string" || !isWithinScalarLimit(item, MAX_CONFIG_PATH_SCALARS)) {
            continue;
        }
        const isSystem = isSafeSystemPath(item);
        const isVault = !isSystem && isSafeVaultRelativePath(item);
        if (!isSystem && !isVault) {
            continue;
        }
        const compareKey = normalizePathCompareKey(item, isSystem ? "system" : "vault");
        if (seen.has(compareKey)) {
            continue;
        }
        seen.add(compareKey);
        result.push(item);
    }
    return result;
}

/**
 * Reads a bounded safe vault or system directory path for session restoration, or `null` when absent/invalid.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @returns {string | null}
 */
function readOwnSafeSessionPath(record, key) {
    const raw = readOwnValue(record, key);
    if (typeof raw !== "string" || raw.length === 0 || !isWithinScalarLimit(raw, MAX_CONFIG_PATH_SCALARS)) {
        return null;
    }
    if (isSafeVaultRelativePath(raw) || isSafeSystemPath(raw)) {
        return raw;
    }
    return null;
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
 *   restoreSession: boolean,
 *   sessionLeftPath: string | null,
 *   sessionRightPath: string | null,
 *   sessionSplit: boolean,
 *   showHidden: boolean,
 *   sortBy: "kind" | "name" | "newest" | "oldest" | "size",
 *   sortDirection: "asc" | "desc",
 *   startSplit: boolean,
 *   viewMode: "columns" | "grid" | "list",
 * }} NormalizedPluginConfig
 */
