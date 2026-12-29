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
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    isWithinScalarLimit,
    joinDirectoryPath,
    measureUtf8ByteLength,
    normalizeFileUriToLocalPath,
    normalizeLocalPathLinkTarget,
    normalizePathCompareKey,
    normalizePathForCompare,
    resolveImmediateChildPath,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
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
import { getHistoryState, setHistoryState } from "./file_browser_workspace.js";

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const DEFAULT_WINDOW_TITLE = "Files";
const INTERNAL_VIEW_MODES = new Set(["list", "grid"]);
const MAX_CONFIG_PATH_SCALARS = 512;
const MAX_ERROR_LENGTH = 240;
const MAX_OPEN_MIME_TYPE_LENGTH = 128;
const MAX_OPEN_SIBLINGS = 4096;
const MAX_OPEN_SIBLINGS_UTF8_BYTES = 524_288;
const MAX_PINNED_LIST = 64;
const MAX_WINDOW_HEADER_CHARS = 128;

export const OPTION_FOLDERS_FIRST = "folders_first";
export const OPTION_HIDDEN_PLACES = "hidden_places";
export const OPTION_PINNED_PATHS = "pinned_paths";
export const OPTION_RESTORE_SESSION = "restore_session";
export const OPTION_SESSION_PATH = "session_path";
export const OPTION_SHOW_HIDDEN = "show_hidden";
export const OPTION_SORT_BY = "sort_by";
export const OPTION_SORT_DIRECTION = "sort_direction";
export const OPTION_VIEW_MODE = "view_mode";
export const PLUGIN_ID = "stratomicon-files";
export const VALID_VIEW_MODES = createReadonlyStringSet(INTERNAL_VIEW_MODES);
export const WINDOW_SLOT_ID = "files-browser";
export const WINDOW_TYPE_ID = "stratomicon-files:files-browser";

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
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    isWithinScalarLimit,
    joinDirectoryPath,
    matchesSearchFilter,
    measureUtf8ByteLength,
    normalizeFileUriToLocalPath,
    normalizeLocalPathLinkTarget,
    normalizePathCompareKey,
    normalizePathForCompare,
    normalizeSortDirection,
    normalizeSortField,
    parseSearchQuery,
    resolveImmediateChildPath,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
    sortEntries,
    splitHighlightSegments,
    stripControlCharacters,
    toggleSortDirection,
    VALID_SORT_DIRECTIONS,
    VALID_SORT_FIELDS,
};

/**
 * Returns a bounded contiguous slice of `paths` centered around `currentIndex` within both item-count
 * and UTF-8 byte limits so `plugin-bridge/1` file-open RPCs never exceed host payload caps.
 * @param {ReadonlyArray<string>} paths Deduplicated validated sibling paths in display order.
 * @param {number} currentIndex Zero-based index of the opened file inside `paths`.
 * @param {{ maxCount?: number, maxUtf8Bytes?: number }} [options] Optional override limits.
 * @returns {Array<string> | null}
 */
export function boundOpenSiblingPaths(paths, currentIndex, options = {}) {
    if (!Array.isArray(paths) || !Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= paths.length) {
        return null;
    }
    const maxCount =
        typeof options?.maxCount === "number" && Number.isInteger(options.maxCount) && options.maxCount >= 1
            ? options.maxCount
            : MAX_OPEN_SIBLINGS;
    const maxUtf8Bytes =
        typeof options?.maxUtf8Bytes === "number" && Number.isFinite(options.maxUtf8Bytes) && options.maxUtf8Bytes >= 1
            ? Math.floor(options.maxUtf8Bytes)
            : MAX_OPEN_SIBLINGS_UTF8_BYTES;
    if (paths.length <= maxCount) {
        let totalBytes = 0;
        for (let index = 0; index < paths.length; index += 1) {
            totalBytes += measureUtf8ByteLength(paths[index]) + 2;
            if (totalBytes > maxUtf8Bytes) {
                return sliceBoundedSiblingWindow(paths, currentIndex, maxCount, maxUtf8Bytes);
            }
        }
        return paths.slice();
    }
    return sliceBoundedSiblingWindow(paths, currentIndex, maxCount, maxUtf8Bytes);
}

/**
 * Builds the optional `{ mimeType?, siblings? }` payload passed to `shell.openVaultFile` or `shell.openSystemFile`.
 * Returns `undefined` when neither field is populated.
 * @param {unknown} rawMimeType Optional entry MIME type string.
 * @param {ReadonlyArray<string> | null | undefined} siblings Optional validated sibling path list.
 * @returns {{ mimeType?: string, siblings?: Array<string> } | undefined}
 */
export function buildOpenFileOptions(rawMimeType, siblings) {
    const mimeType =
        typeof rawMimeType === "string"
            ? stripControlCharacters(rawMimeType, MAX_OPEN_MIME_TYPE_LENGTH).trim()
            : "";
    const hasSiblings = Array.isArray(siblings) && siblings.length > 0;
    if (mimeType.length === 0 && !hasSiblings) {
        return undefined;
    }
    /** @type {{ mimeType?: string, siblings?: Array<string> }} */
    const openOptions = {};
    if (mimeType.length > 0) {
        openOptions.mimeType = mimeType;
    }
    if (hasSiblings) {
        openOptions.siblings = [...siblings];
    }
    return openOptions;
}

/**
 * Creates a deep defensive copy of `ExplorerViewState` for rollback snapshots.
 * @param {Record<string, unknown> | null | undefined} rawState Source view state.
 * @returns {ExplorerViewState}
 */
export function cloneExplorerViewState(rawState) {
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
                ? /** @type {"grid" | "list"} */ (rawViewMode)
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
 * Creates initial plugin-owned view state stored inside `UiWindowNavigationState.state`.
 * @returns {ExplorerViewState}
 */
export function createExplorerViewState() {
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
    return "Files operation failed.";
}

/**
 * Returns the typed plugin-owned `ExplorerViewState` on `navigation.state`, initializing if missing.
 * @param {UiWindowNavigationState | null | undefined} navigation Window navigation state.
 * @returns {ExplorerViewState}
 */
export function getExplorerViewState(navigation) {
    if (!navigation || typeof navigation !== "object") {
        return createExplorerViewState();
    }
    const existing = navigation.state;
    if (
        existing &&
        typeof existing === "object" &&
        existing.expandedDirs instanceof Set &&
        typeof existing.searchOpen === "boolean" &&
        typeof existing.searchQuery === "string" &&
        (existing.viewMode === null ||
            (typeof existing.viewMode === "string" && INTERNAL_VIEW_MODES.has(existing.viewMode)))
    ) {
        return /** @type {ExplorerViewState} */ (existing);
    }
    const normalized = cloneExplorerViewState(existing);
    navigation.state = normalized;
    return normalized;
}

/**
 * Reads the remembered focused entry path from the active window history state.
 * @param {UiWindowNavigationState} navigation Window navigation state.
 * @returns {string | null}
 */
export function getFocusPath(navigation) {
    const stored = getHistoryState(navigation);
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
        sessionPath: null,
        showHidden: false,
        sortBy: "name",
        sortDirection: "asc",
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
        sessionPath: readOwnSafeSessionPath(record, OPTION_SESSION_PATH),
        showHidden: readOwnBool(record, OPTION_SHOW_HIDDEN, false),
        sortBy,
        sortDirection: normalizeSortDirection(readOwnValue(record, OPTION_SORT_DIRECTION), sortBy),
        viewMode: normalizeViewMode(readOwnValue(record, OPTION_VIEW_MODE)),
    };
}

/**
 * Normalizes a window view mode into `"list"` or `"grid"`.
 * @param {unknown} rawMode Raw view mode.
 * @returns {"grid" | "list"}
 */
export function normalizeViewMode(rawMode) {
    if (typeof rawMode === "string" && INTERNAL_VIEW_MODES.has(rawMode)) {
        return /** @type {"grid" | "list"} */ (rawMode);
    }
    return "list";
}

/**
 * Resolves the sanitized Tile Window title (current folder or virtual view name) and optional
 * disambiguating path subtitle for `windowShell.setTitle` / `windowShell.setSubtitle`.
 * @param {UiWorkspaceLocation | null | undefined} location Active window location.
 * @param {Partial<import("./fs_adapter.js").ExplorerCapabilities> | null | undefined} capabilities Active adapter capabilities.
 * @param {ReadonlyArray<SystemPlaceEntry> | null} [places] Optional host places list for home-label alignment.
 * @returns {{ subtitle: string | null, title: string }}
 */
export function resolveWindowShellHeaderMeta(location, capabilities, places = null) {
    const mode = capabilities?.mode === "system" ? "system" : "vault";
    const homeLabel =
        typeof capabilities?.homeLabel === "string" && capabilities.homeLabel.length > 0
            ? capabilities.homeLabel
            : mode === "system"
              ? "~"
              : "Vault";
    const readableHomeTitle = homeLabel === "~" ? "Home" : homeLabel;

    if (!location || location.kind !== "directory") {
        const rawVirtualTitle =
            location?.kind === "recents"
                ? "Recents"
                : location?.kind === "trash"
                  ? "Trash"
                  : typeof location?.title === "string" && location.title.length > 0
                    ? location.title
                    : DEFAULT_WINDOW_TITLE;
        const title =
            stripControlCharacters(rawVirtualTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
        return { subtitle: null, title };
    }

    const rawPath = getLocationPath(location).trim();
    if (rawPath.length === 0) {
        const title =
            stripControlCharacters(readableHomeTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
        return { subtitle: null, title };
    }

    const homePath = typeof capabilities?.homePath === "string" ? capabilities.homePath.trim() : "";
    const isTildeRoot = mode === "system" && rawPath === "~";
    const effectivePath = isTildeRoot && homePath.length > 0 ? homePath : rawPath;
    const hasSystemParent = mode === "system" && getParentPath(effectivePath, "system") !== null;
    const matchesSystemHome =
        mode === "system" &&
        (isTildeRoot ||
            (hasSystemParent &&
                homePath.length > 0 &&
                normalizePathCompareKey(effectivePath, "system") ===
                    normalizePathCompareKey(homePath, "system")));
    const homePlaceLabel = matchesSystemHome ? resolveHomePlaceLabel(effectivePath, places) : null;
    const rawTitle = matchesSystemHome
        ? homePlaceLabel || readableHomeTitle
        : extractLocationTitle(location, readableHomeTitle);
    const title = stripControlCharacters(rawTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
    const cleanPath = stripControlCharacters(effectivePath, MAX_WINDOW_HEADER_CHARS).trim();
    const includeSubtitle =
        cleanPath.length > 0 && cleanPath !== title && (mode !== "system" || hasSystemParent);
    return { subtitle: includeSubtitle ? cleanPath : null, title };
}

/**
 * Stores the focused entry path in the active window history state.
 * @param {UiWindowNavigationState} navigation Mutable window navigation state.
 * @param {string | null} focusPath Focused item path to remember, or `null` to clear.
 */
export function setFocusPath(navigation, focusPath) {
    setHistoryState(
        navigation,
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
 * Finds the matching `home` place label for `targetPath` when host places are loaded.
 * @param {string} targetPath Normalized desktop home directory path.
 * @param {ReadonlyArray<SystemPlaceEntry> | null} places Host places list.
 * @returns {string | null}
 */
function resolveHomePlaceLabel(targetPath, places) {
    if (!Array.isArray(places) || places.length === 0) {
        return null;
    }
    const targetKey = normalizePathCompareKey(targetPath, "system");
    for (const place of places) {
        if (
            place?.kind !== "home" ||
            typeof place.path !== "string" ||
            typeof place.label !== "string" ||
            place.path.length === 0
        ) {
            continue;
        }
        if (normalizePathCompareKey(place.path, "system") !== targetKey) {
            continue;
        }
        const cleaned = stripControlCharacters(place.label, MAX_WINDOW_HEADER_CHARS).trim();
        if (cleaned.length > 0 && cleaned !== "~") {
            return cleaned;
        }
    }
    return null;
}

/**
 * Expands a balanced contiguous window around `currentIndex` within `maxCount` and `maxUtf8Bytes`.
 * @param {ReadonlyArray<string>} paths Validated sibling paths.
 * @param {number} currentIndex Opened entry index.
 * @param {number} maxCount Maximum retained sibling count.
 * @param {number} maxUtf8Bytes Maximum retained UTF-8 byte budget (including JSON quotes per path).
 * @returns {Array<string> | null}
 */
function sliceBoundedSiblingWindow(paths, currentIndex, maxCount, maxUtf8Bytes) {
    const currentBytes = measureUtf8ByteLength(paths[currentIndex]) + 2;
    if (currentBytes > maxUtf8Bytes) {
        return null;
    }
    let start = currentIndex;
    let end = currentIndex;
    let usedBytes = currentBytes;
    let preferLeft = true;
    while (end - start + 1 < maxCount) {
        const canStepLeft = start > 0;
        const canStepRight = end + 1 < paths.length;
        if (!canStepLeft && !canStepRight) {
            break;
        }
        const firstSideLeft = preferLeft ? canStepLeft : !canStepRight;
        preferLeft = !preferLeft;
        const firstIndex = firstSideLeft ? start - 1 : end + 1;
        const firstBytes = measureUtf8ByteLength(paths[firstIndex]) + 2;
        if (usedBytes + firstBytes <= maxUtf8Bytes) {
            if (firstSideLeft) {
                start -= 1;
            } else {
                end += 1;
            }
            usedBytes += firstBytes;
            continue;
        }
        const canStepOther = firstSideLeft ? canStepRight : canStepLeft;
        if (!canStepOther) {
            break;
        }
        const otherIndex = firstSideLeft ? end + 1 : start - 1;
        const otherBytes = measureUtf8ByteLength(paths[otherIndex]) + 2;
        if (usedBytes + otherBytes > maxUtf8Bytes) {
            break;
        }
        if (firstSideLeft) {
            end += 1;
        } else {
            start -= 1;
        }
        usedBytes += otherBytes;
    }
    return paths.slice(start, end + 1);
}

/**
 * @typedef {{
 *   expandedDirs: Set<string>,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   viewMode: "grid" | "list" | null,
 * }} ExplorerViewState
 */

/**
 * @typedef {{
 *   foldersFirst: boolean,
 *   hiddenPlaces: Array<string>,
 *   pinnedPaths: Array<string>,
 *   restoreSession: boolean,
 *   sessionPath: string | null,
 *   showHidden: boolean,
 *   sortBy: "kind" | "name" | "newest" | "oldest" | "size",
 *   sortDirection: "asc" | "desc",
 *   viewMode: "grid" | "list",
 * }} NormalizedPluginConfig
 */
