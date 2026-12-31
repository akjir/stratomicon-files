// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure Layer-1 navigation helpers for `stratomicon-files`: type-ahead incremental jump,
 * desktop/vault address-bar path Tab completion, pinned-folder drag reordering,
 * mode-scoped path compatibility checks, and session restore planning.
 */

import { readOwnValue } from "./file_browser_constants.js";
import {
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    isWithinScalarLimit,
    LEADING_DOUBLE_SEPARATOR_PATTERN,
    normalizeLocalPathLinkTarget,
    stripControlCharacters,
    WINDOWS_DRIVE_PATTERN,
} from "./file_browser_path_security.js";
import {
    expandHomeShorthand,
    joinDirectoryPath,
    NATURAL_NAME_COLLATOR,
    normalizePathCompareKey,
    resolveVaultDirRelativePathFromSystemPath,
    stripTrailingSeparatorsPreservingRoot,
    WINDOWS_DRIVE_ONLY_PATTERN,
} from "./file_browser_paths.js";

const DEFAULT_TYPEAHEAD_TIMEOUT_MS = 700;
const MAX_ADDRESS_INPUT_CHARS = 4096;
const MAX_COMPATIBLE_PATH_SCALARS = 512;
const MAX_TYPEAHEAD_CHARS = 64;
const MAX_TYPEAHEAD_TIMEOUT_MS = 5000;
const MIN_TYPEAHEAD_TIMEOUT_MS = 100;

/**
 * Computes Tab-completion candidates and the next completed value for a parsed address seed.
 * @param {AddressCompletionSeed | null | undefined} seed Parsed parent directory and prefix seed.
 * @param {ReadonlyArray<CompletionDirectoryEntry>} directoryEntries Entries listed from `seed.parentDir`.
 * @param {{ appendSeparatorOnSingle?: boolean, mode?: "system" | "vault", reverse?: boolean }} [options] Completion options.
 * @returns {AddressCompletionResult}
 */
export function completeAddressPath(seed, directoryEntries, options = {}) {
    if (
        !seed ||
        typeof seed !== "object" ||
        typeof seed.parentDir !== "string" ||
        typeof seed.prefix !== "string" ||
        !Array.isArray(directoryEntries)
    ) {
        return { candidates: [], completedValue: null, index: -1 };
    }
    const mode = options?.mode === "system" ? "system" : "vault";
    const separator = seed.separator === "\\" ? "\\" : "/";
    const matched = collectMatchedDirectories(seed, directoryEntries, mode, separator);
    if (matched.length === 0) {
        return { candidates: [], completedValue: null, index: -1 };
    }
    matched.sort(compareMatchedDirectories);
    const candidates = matched.map((item) => item.path);
    if (candidates.length === 1) {
        const onlyCandidate = candidates[0];
        const needsSeparator =
            Boolean(options?.appendSeparatorOnSingle) &&
            !onlyCandidate.endsWith("/") &&
            !onlyCandidate.endsWith("\\");
        const completedValue = needsSeparator ? `${onlyCandidate}${separator}` : onlyCandidate;
        return { candidates, completedValue, index: 0 };
    }
    const longestCommonPrefix = computeLongestCommonPrefix(matched);
    const longestPrefixPath =
        longestCommonPrefix.length > seed.prefix.length
            ? joinDirectoryPath(seed.parentDir, longestCommonPrefix, mode, separator)
            : null;
    const isLongestPrefixSafe =
        longestPrefixPath !== null &&
        (mode === "system" ? isSafeSystemPath(longestPrefixPath) : isSafeVaultRelativePath(longestPrefixPath));
    if (isLongestPrefixSafe) {
        return { candidates, completedValue: longestPrefixPath, index: -1 };
    }
    const selectedIndex = options?.reverse ? candidates.length - 1 : 0;
    return { candidates, completedValue: candidates[selectedIndex], index: selectedIndex };
}

/**
 * Parses and validates raw address-bar input into a parent directory and filename prefix seed.
 * @param {unknown} rawInput Raw text currently typed in the address bar.
 * @param {{ homePath?: string, mode: "system" | "vault", separator?: "/" | "\\" }} options Path context.
 * @returns {AddressCompletionSeed | null}
 */
export function computeAddressCompletionSeed(rawInput, options) {
    if (typeof rawInput !== "string" || rawInput.length > MAX_ADDRESS_INPUT_CHARS) {
        return null;
    }
    if (stripControlCharacters(rawInput) !== rawInput) {
        return null;
    }
    const mode = options?.mode === "system" ? "system" : "vault";
    return mode === "vault"
        ? computeVaultCompletionSeed(rawInput)
        : computeSystemCompletionSeed(rawInput, options);
}

/**
 * Creates a disposable incremental type-ahead search controller with bounded timeout and buffer length.
 * @param {{ timeoutMs?: number }} [options] Optional reset timeout configuration.
 * @returns {TypeaheadController}
 */
export function createTypeaheadController(options = {}) {
    const timeoutMs = clampTypeaheadTimeout(options?.timeoutMs);
    let buffer = "";
    let disposed = false;
    /** @type {string | null} */
    let lastPaneId = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timerId = null;

    /** Clears the accumulated buffer, pane tracking, and pending expiry timer. */
    function reset() {
        if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
        }
        buffer = "";
        lastPaneId = null;
    }

    /** Reschedules the inactivity timeout that clears the buffer. */
    function scheduleReset() {
        if (timerId !== null) {
            clearTimeout(timerId);
        }
        timerId = setTimeout(() => {
            timerId = null;
            buffer = "";
            lastPaneId = null;
        }, timeoutMs);
    }

    /**
     * Processes one printable key against `rows` for `paneId` and returns the updated buffer and match.
     * @param {string} paneId Active pane identifier.
     * @param {unknown} rawKey Single printable key character.
     * @param {ReadonlyArray<TypeaheadRowInput>} rows Visible rows in display order.
     * @param {string | null | undefined} currentCursorId Currently focused entry path.
     * @returns {TypeaheadMatchResult}
     */
    function handleKey(paneId, rawKey, rows, currentCursorId) {
        if (
            disposed ||
            typeof rawKey !== "string" ||
            rawKey.length !== 1 ||
            stripControlCharacters(rawKey) !== rawKey ||
            !isWithinScalarLimit(rawKey, 1) ||
            !Array.isArray(rows) ||
            rows.length === 0
        ) {
            return { buffer: "", matchedPath: null };
        }
        if (paneId !== lastPaneId) {
            buffer = "";
        }
        lastPaneId = paneId;
        scheduleReset();

        const lowerKey = rawKey.toLowerCase();
        const nextBuffer = (buffer + lowerKey).slice(0, MAX_TYPEAHEAD_CHARS);
        const currentIndex = findRowIndexByPath(rows, currentCursorId);
        const resolved = resolveTypeaheadMatch(rows, nextBuffer, lowerKey, currentIndex);
        buffer = resolved.buffer;
        return resolved;
    }

    /** Marks the controller permanently disposed and clears any pending timeout. */
    function dispose() {
        disposed = true;
        reset();
    }

    return { dispose, handleKey, isTypeaheadKey: isPrintableTypeaheadKey, reset };
}

/**
 * Checks whether `candidatePath` is a non-empty bounded path valid for `mode` (disallowing `~` in system mode).
 * @param {unknown} candidatePath Candidate path string.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {boolean}
 */
export function isPathCompatibleWithMode(candidatePath, mode) {
    if (
        typeof candidatePath !== "string" ||
        candidatePath.length === 0 ||
        !isWithinScalarLimit(candidatePath, MAX_COMPATIBLE_PATH_SCALARS)
    ) {
        return false;
    }
    if (mode === "system") {
        return isStrictAbsoluteSystemPath(candidatePath);
    }
    return isSafeVaultRelativePath(candidatePath);
}

/**
 * Returns true when a keyboard event represents a single printable type-ahead character
 * without modifier keys, IME composition, control codes, or reserved shortcut keys.
 * @param {{ altKey?: boolean, ctrlKey?: boolean, isComposing?: boolean, key?: unknown, metaKey?: boolean } | null | undefined} event Keyboard event.
 * @returns {boolean}
 */
export function isPrintableTypeaheadKey(event) {
    if (!event || typeof event !== "object") {
        return false;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
        return false;
    }
    if (typeof event.key !== "string" || event.key.length !== 1) {
        return false;
    }
    if (event.key === " " || event.key === "/" || event.key === "?") {
        return false;
    }
    return stripControlCharacters(event.key) === event.key && isWithinScalarLimit(event.key, 1);
}

/**
 * Purely reorders `pinnedPaths` by moving `draggedPath` before or after `targetPath`.
 * Returns `null` when either path is absent, indices match, position is invalid, or order is unchanged.
 * @param {ReadonlyArray<string>} pinnedPaths Current pinned sidebar paths.
 * @param {string} draggedPath Path of the dragged pin.
 * @param {string} targetPath Path of the drop target pin.
 * @param {"after" | "before"} position Drop placement relative to `targetPath`.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<string> | null}
 */
export function reorderPinnedPaths(pinnedPaths, draggedPath, targetPath, position, mode) {
    if (
        !Array.isArray(pinnedPaths) ||
        pinnedPaths.length < 2 ||
        typeof draggedPath !== "string" ||
        typeof targetPath !== "string" ||
        (position !== "before" && position !== "after")
    ) {
        return null;
    }
    const effectiveMode = mode === "system" ? "system" : "vault";
    const draggedKey = normalizePathCompareKey(draggedPath, effectiveMode);
    const targetKey = normalizePathCompareKey(targetPath, effectiveMode);
    if (draggedKey.length === 0 || targetKey.length === 0 || draggedKey === targetKey) {
        return null;
    }
    const indices = findPinDragIndices(pinnedPaths, draggedKey, targetKey, effectiveMode);
    if (indices === null) {
        return null;
    }
    const nextPaths = [...pinnedPaths];
    const [movedItem] = nextPaths.splice(indices.draggedIndex, 1);
    const adjustedTarget = indices.draggedIndex < indices.targetIndex ? indices.targetIndex - 1 : indices.targetIndex;
    const insertIndex = position === "after" ? adjustedTarget + 1 : adjustedTarget;
    nextPaths.splice(insertIndex, 0, movedItem);
    return arraysHaveSameElements(pinnedPaths, nextPaths) ? null : nextPaths;
}

/**
 * Resolves an incoming `local_path` link target against the active filesystem mode (`system` or
 * `vault`), expanding `~` and aligning Windows separators in System-FS mode or mapping strictly
 * contained in-vault paths in Vault mode.
 * @param {unknown} rawTarget Raw link target string.
 * @param {{ homePath?: string, mode?: "system" | "vault", pathSeparator?: "/" | "\\" } | null | undefined} capabilities Active capabilities.
 * @param {string | null | undefined} activeVaultPath Active Stratomicon vault root path.
 * @returns {LocalPathLinkCandidate}
 */
export function resolveLocalPathLinkCandidate(rawTarget, capabilities, activeVaultPath) {
    const normalized = normalizeLocalPathLinkTarget(rawTarget);
    if (normalized === null) {
        return { kind: "invalid", path: null };
    }
    const mode = capabilities?.mode === "system" ? "system" : "vault";
    if (mode === "vault") {
        if (isTildeShorthand(normalized)) {
            return { kind: "outside_vault", path: null };
        }
        const vaultRelative = resolveVaultDirRelativePathFromSystemPath(normalized, activeVaultPath);
        if (vaultRelative === null) {
            return { kind: "outside_vault", path: null };
        }
        return { kind: "vault", path: vaultRelative };
    }
    const separator = capabilities?.pathSeparator === "\\" ? "\\" : "/";
    const homePath = typeof capabilities?.homePath === "string" ? capabilities.homePath : "";
    const expanded = isTildeShorthand(normalized)
        ? expandHomeShorthand(normalized, homePath, separator)
        : normalized;
    if (isTildeShorthand(expanded)) {
        return { kind: "invalid", path: null };
    }
    const aligned =
        separator === "\\" && WINDOWS_DRIVE_PATTERN.test(expanded)
            ? expanded.replace(/\//g, "\\")
            : expanded;
    const finalPath = stripTrailingSeparatorsPreservingRoot(aligned);
    if (!isStrictAbsoluteSystemPath(finalPath)) {
        return { kind: "invalid", path: null };
    }
    return { kind: "system", path: finalPath };
}

/**
 * Resolves the validated initial directory path for legacy session restore under `capabilities.mode`.
 * @param {Record<string, unknown> | null | undefined} config Normalized plugin configuration.
 * @param {{ mode?: "system" | "vault" } | null | undefined} capabilities Active filesystem capabilities.
 * @returns {SessionRestorePlan}
 */
export function resolveSessionRestorePlan(config, capabilities) {
    const mode = capabilities?.mode === "system" || capabilities?.mode === "vault" ? capabilities.mode : null;
    if (readOwnValue(config, "restoreSession") !== true || mode === null) {
        return { path: null };
    }
    const rawPath = readOwnValue(config, "sessionPath");
    const path = isPathCompatibleWithMode(rawPath, mode) ? /** @type {string} */ (rawPath) : null;
    return { path };
}

/**
 * Returns true when two string arrays have identical length and element-by-element strict equality.
 * @param {ReadonlyArray<string>} left First array.
 * @param {ReadonlyArray<string>} right Second array.
 * @returns {boolean}
 */
function arraysHaveSameElements(left, right) {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

/**
 * Clamps a caller-supplied type-ahead timeout to `[100, 5000]` milliseconds with a `700` ms default.
 * @param {unknown} rawTimeoutMs Caller timeout option.
 * @returns {number}
 */
function clampTypeaheadTimeout(rawTimeoutMs) {
    if (typeof rawTimeoutMs !== "number" || !Number.isFinite(rawTimeoutMs)) {
        return DEFAULT_TYPEAHEAD_TIMEOUT_MS;
    }
    const truncated = Math.trunc(rawTimeoutMs);
    return Math.min(MAX_TYPEAHEAD_TIMEOUT_MS, Math.max(MIN_TYPEAHEAD_TIMEOUT_MS, truncated));
}

/**
 * Collects unique safe directory completion candidates whose names match `seed.prefix` case-insensitively.
 * @param {AddressCompletionSeed} seed Parsed address completion seed.
 * @param {ReadonlyArray<CompletionDirectoryEntry>} directoryEntries Candidate directory listing entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {"/" | "\\"} separator Path separator.
 * @returns {Array<{ name: string, path: string }>}
 */
function collectMatchedDirectories(seed, directoryEntries, mode, separator) {
    const prefixLower = seed.prefix.toLowerCase();
    /** @type {Array<{ name: string, path: string }>} */
    const matched = [];
    /** @type {Set<string>} */
    const seenPaths = new Set();
    for (let index = 0; index < directoryEntries.length; index += 1) {
        const entry = directoryEntries[index];
        if (!isMatchingDirectoryEntry(entry, prefixLower)) {
            continue;
        }
        const candidatePath = joinDirectoryPath(seed.parentDir, entry.name, mode, separator);
        const isSafe = mode === "system" ? isSafeSystemPath(candidatePath) : isSafeVaultRelativePath(candidatePath);
        if (!isSafe || seenPaths.has(candidatePath)) {
            continue;
        }
        seenPaths.add(candidatePath);
        matched.push({ name: entry.name, path: candidatePath });
    }
    return matched;
}

/**
 * Computes the case-insensitive common prefix length of two strings bounded by `maxLength`,
 * advancing by full Unicode code points so surrogate pairs are never split.
 * @param {string} left First string.
 * @param {string} right Second string.
 * @param {number} maxLength Upper bound on UTF-16 code units to compare.
 * @returns {number}
 */
function commonPrefixLengthCaseInsensitive(left, right, maxLength) {
    const limit = Math.min(maxLength, left.length, right.length);
    let length = 0;
    while (length < limit) {
        const leftCodePoint = left.codePointAt(length) ?? 0;
        const rightCodePoint = right.codePointAt(length) ?? 0;
        const leftStep = leftCodePoint > 0xffff ? 2 : 1;
        const rightStep = rightCodePoint > 0xffff ? 2 : 1;
        if (leftStep !== rightStep || length + leftStep > limit) {
            break;
        }
        const leftSegment = left.slice(length, length + leftStep).toLowerCase();
        const rightSegment = right.slice(length, length + rightStep).toLowerCase();
        if (leftSegment !== rightSegment) {
            break;
        }
        length += leftStep;
    }
    return length;
}

/**
 * Compares two matched directory records using natural numeric collation with deterministic tie-breaking.
 * @param {{ name: string, path: string }} left Left candidate.
 * @param {{ name: string, path: string }} right Right candidate.
 * @returns {number}
 */
function compareMatchedDirectories(left, right) {
    const compared = NATURAL_NAME_COLLATOR.compare(left.name, right.name);
    if (compared !== 0) {
        return compared;
    }
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

/**
 * Computes the longest case-insensitive common prefix across matched directory names,
 * preserving the casing of the first sorted entry.
 * @param {ReadonlyArray<{ name: string }>} matchedEntries Non-empty sorted directory candidates.
 * @returns {string}
 */
function computeLongestCommonPrefix(matchedEntries) {
    if (matchedEntries.length === 0) {
        return "";
    }
    const firstName = matchedEntries[0].name;
    let prefixLength = firstName.length;
    for (let index = 1; index < matchedEntries.length && prefixLength > 0; index += 1) {
        prefixLength = commonPrefixLengthCaseInsensitive(firstName, matchedEntries[index].name, prefixLength);
    }
    return firstName.slice(0, prefixLength);
}

/**
 * Computes a validated address-completion seed for desktop POSIX and Windows system paths.
 * @param {string} rawInput Control-free raw address input.
 * @param {{ homePath?: string, separator?: "/" | "\\" }} options Path context.
 * @returns {AddressCompletionSeed | null}
 */
function computeSystemCompletionSeed(rawInput, options) {
    const trimmed = rawInput.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const useTildePrefix = isTildeShorthand(trimmed);
    const homePath = typeof options?.homePath === "string" ? options.homePath : "";
    const defaultSeparator = resolveDefaultSystemSeparator(options);
    const expanded = useTildePrefix ? expandHomeShorthand(trimmed, homePath, defaultSeparator) : trimmed;
    if (isTildeShorthand(expanded) || LEADING_DOUBLE_SEPARATOR_PATTERN.test(expanded)) {
        return null;
    }
    const resolvedSeparator = resolveSystemSeparator(expanded, defaultSeparator);
    const cleanHomePath = stripTrailingSeparatorsPreservingRoot(homePath);
    const isTildeRoot = useTildePrefix && cleanHomePath.length > 0 && expanded === cleanHomePath;
    const split = splitSystemSeedPath(expanded, isTildeRoot);
    if (split === null || split.prefix.trim() === "..") {
        return null;
    }
    if (WINDOWS_DRIVE_PATTERN.test(expanded) && split.prefix.includes(":")) {
        return null;
    }
    if (!isStrictAbsoluteSystemPath(split.parentDir)) {
        return null;
    }
    return { parentDir: split.parentDir, prefix: split.prefix, separator: resolvedSeparator, useTildePrefix };
}

/**
 * Computes a validated address-completion seed for vault-relative paths.
 * @param {string} rawInput Control-free raw address input.
 * @returns {AddressCompletionSeed | null}
 */
function computeVaultCompletionSeed(rawInput) {
    const trimmed = rawInput.trimStart();
    const lowered = trimmed.toLowerCase();
    if (
        trimmed.startsWith("/") ||
        trimmed.includes("\\") ||
        trimmed.includes(":") ||
        lowered.includes("%2f") ||
        lowered.includes("%5c")
    ) {
        return null;
    }
    const lastSlashIndex = trimmed.lastIndexOf("/");
    const parentDir = lastSlashIndex >= 0 ? trimmed.slice(0, lastSlashIndex) : "";
    const prefix = lastSlashIndex >= 0 ? trimmed.slice(lastSlashIndex + 1) : trimmed;
    if (prefix.trim() === "..") {
        return null;
    }
    if (parentDir !== "" && !isSafeVaultRelativePath(parentDir)) {
        return null;
    }
    return { parentDir, prefix, separator: "/", useTildePrefix: false };
}

/**
 * Locates distinct dragged and target pin indices inside `pinnedPaths` under normalized comparison.
 * @param {ReadonlyArray<string>} pinnedPaths Current pinned paths.
 * @param {string} draggedKey Normalized dragged path key.
 * @param {string} targetKey Normalized target path key.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {{ draggedIndex: number, targetIndex: number } | null}
 */
function findPinDragIndices(pinnedPaths, draggedKey, targetKey, mode) {
    let draggedIndex = -1;
    let targetIndex = -1;
    for (let index = 0; index < pinnedPaths.length; index += 1) {
        const item = pinnedPaths[index];
        if (typeof item !== "string") {
            continue;
        }
        const key = normalizePathCompareKey(item, mode);
        if (draggedIndex < 0 && key === draggedKey) {
            draggedIndex = index;
        }
        if (targetIndex < 0 && key === targetKey) {
            targetIndex = index;
        }
    }
    if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) {
        return null;
    }
    return { draggedIndex, targetIndex };
}

/**
 * Scans `rows` circularly starting from `startIndex` and returns the first path matching `prefix`
 * without allocating intermediate `{ lowerName, path }` objects or calling `.toLowerCase()` on non-matching ASCII rows.
 * @param {ReadonlyArray<TypeaheadRowInput>} rows Visible rows in display order.
 * @param {string} prefix Lowercase prefix to match.
 * @param {number} startIndex First row index to inspect.
 * @returns {string | null}
 */
function findPrefixMatchPath(rows, prefix, startIndex) {
    const count = rows.length;
    if (count === 0 || prefix.length === 0) {
        return null;
    }
    const normalizedStart = startIndex >= 0 && startIndex < count ? startIndex : 0;
    const firstPrefixCode = prefix.charCodeAt(0);
    const hasAsciiFirstPrefix = firstPrefixCode < 0x80;
    const isSingleCharPrefix = prefix.length === 1;
    for (let offset = 0; offset < count; offset += 1) {
        const source = resolveTypeaheadRowSource(rows[(normalizedStart + offset) % count]);
        if (source === null || typeof source.name !== "string" || typeof source.path !== "string") {
            continue;
        }
        const name = source.name;
        if (name.length === 0) {
            continue;
        }
        if (hasAsciiFirstPrefix) {
            const firstNameCode = name.charCodeAt(0);
            if (firstNameCode < 0x80) {
                const foldedFirst =
                    firstNameCode >= 0x41 && firstNameCode <= 0x5a ? firstNameCode + 32 : firstNameCode;
                if (foldedFirst !== firstPrefixCode) {
                    continue;
                }
                if (isSingleCharPrefix) {
                    return source.path;
                }
            }
        }
        if (name.toLowerCase().startsWith(prefix)) {
            return source.path;
        }
    }
    return null;
}

/**
 * Finds the index of `targetPath` within `rows`, returning `-1` when absent.
 * @param {ReadonlyArray<TypeaheadRowInput>} rows Visible rows.
 * @param {string | null | undefined} targetPath Cursor path identifier.
 * @returns {number}
 */
function findRowIndexByPath(rows, targetPath) {
    if (typeof targetPath !== "string" || targetPath.length === 0) {
        return -1;
    }
    for (let index = 0; index < rows.length; index += 1) {
        const source = resolveTypeaheadRowSource(rows[index]);
        if (source !== null && typeof source.name === "string" && source.path === targetPath) {
            return index;
        }
    }
    return -1;
}

/**
 * Returns true when `entry` is a non-trashed directory with a single-segment name matching `prefixLower`.
 * @param {CompletionDirectoryEntry | null | undefined} entry Candidate directory listing item.
 * @param {string} prefixLower Lowercase target prefix.
 * @returns {entry is { isDir: true, name: string, trashId?: null | undefined }}
 */
function isMatchingDirectoryEntry(entry, prefixLower) {
    if (
        !entry ||
        typeof entry !== "object" ||
        entry.isDir !== true ||
        (entry.trashId !== null && entry.trashId !== undefined)
    ) {
        return false;
    }
    if (typeof entry.name !== "string" || entry.name.length === 0) {
        return false;
    }
    if (entry.name.includes("/") || entry.name.includes("\\")) {
        return false;
    }
    return entry.name.toLowerCase().startsWith(prefixLower);
}

/**
 * Returns true when `text` is non-empty and consists strictly of repetitions of `segment`.
 * @param {string} text Candidate buffer text.
 * @param {string} segment Lowercased key segment to check.
 * @returns {boolean}
 */
function isRepeatedCharacter(text, segment) {
    const step = segment.length;
    if (text.length === 0 || step === 0 || text.length % step !== 0) {
        return false;
    }
    for (let index = 0; index < text.length; index += step) {
        if (text.slice(index, index + step) !== segment) {
            return false;
        }
    }
    return true;
}

/**
 * Resolves the fallback platform separator for system completion when input lacks explicit slashes.
 * @param {{ homePath?: string, separator?: "/" | "\\" } | null | undefined} options Path context.
 * @returns {"/" | "\\"}
 */
function resolveDefaultSystemSeparator(options) {
    if (options?.separator === "\\") {
        return "\\";
    }
    if (options?.separator === "/") {
        return "/";
    }
    return typeof options?.homePath === "string" && options.homePath.includes("\\") ? "\\" : "/";
}

/**
 * Resolves the separator character reflected in an expanded system path.
 * @param {string} expandedPath Expanded desktop path.
 * @param {"/" | "\\"} defaultSeparator Fallback platform separator.
 * @returns {"/" | "\\"}
 */
function resolveSystemSeparator(expandedPath, defaultSeparator) {
    if (expandedPath.includes("\\")) {
        return "\\";
    }
    if (expandedPath.includes("/")) {
        return "/";
    }
    return defaultSeparator;
}

/**
 * Resolves the next type-ahead buffer and matched path for a keystroke against `rows`.
 * @param {ReadonlyArray<TypeaheadRowInput>} rows Non-empty visible rows.
 * @param {string} nextBuffer Candidate appended buffer.
 * @param {string} lowerKey Lowercase single pressed key.
 * @param {number} currentIndex Current cursor row index (`-1` if absent).
 * @returns {TypeaheadMatchResult}
 */
function resolveTypeaheadMatch(rows, nextBuffer, lowerKey, currentIndex) {
    const nextStartIndex = currentIndex >= 0 ? (currentIndex + 1) % rows.length : 0;
    if (nextBuffer.length > lowerKey.length && isRepeatedCharacter(nextBuffer, lowerKey)) {
        const repeatedMatch = findPrefixMatchPath(rows, nextBuffer, Math.max(0, currentIndex));
        if (repeatedMatch !== null) {
            return { buffer: nextBuffer, matchedPath: repeatedMatch };
        }
        return { buffer: lowerKey, matchedPath: findPrefixMatchPath(rows, lowerKey, nextStartIndex) };
    }
    const searchStartIndex = nextBuffer === lowerKey ? nextStartIndex : Math.max(0, currentIndex);
    return { buffer: nextBuffer, matchedPath: findPrefixMatchPath(rows, nextBuffer, searchStartIndex) };
}

/**
 * Extracts the flat row/entry object from either a `VisiblePaneRow` or a flat entry object.
 * @param {TypeaheadRowInput | null | undefined} row Candidate visible row.
 * @returns {{ name?: unknown, path?: unknown } | null}
 */
function resolveTypeaheadRowSource(row) {
    if (!row || typeof row !== "object") {
        return null;
    }
    return "entry" in row && row.entry && typeof row.entry === "object" ? row.entry : row;
}

/**
 * Splits an expanded absolute system path into `{ parentDir, prefix }`, or returns `null` if relative.
 * @param {string} expandedPath Tilde-expanded desktop path.
 * @param {boolean} forceDirectoryRoot Whether the path directly represents the expanded home root.
 * @returns {{ parentDir: string, prefix: string } | null}
 */
function splitSystemSeedPath(expandedPath, forceDirectoryRoot) {
    if (forceDirectoryRoot) {
        return { parentDir: expandedPath, prefix: "" };
    }
    if (expandedPath.endsWith("/") || expandedPath.endsWith("\\")) {
        return { parentDir: stripTrailingSeparatorsPreservingRoot(expandedPath), prefix: "" };
    }
    const lastSeparatorIndex = Math.max(expandedPath.lastIndexOf("/"), expandedPath.lastIndexOf("\\"));
    if (lastSeparatorIndex < 0) {
        return null;
    }
    if (lastSeparatorIndex === 0) {
        return { parentDir: "/", prefix: expandedPath.slice(1) };
    }
    const rawParent = expandedPath.slice(0, lastSeparatorIndex);
    const parentDir = WINDOWS_DRIVE_ONLY_PATTERN.test(rawParent)
        ? `${rawParent}${expandedPath[lastSeparatorIndex]}`
        : rawParent;
    return { parentDir, prefix: expandedPath.slice(lastSeparatorIndex + 1) };
}

/**
 * @typedef {{ parentDir: string, prefix: string, separator: "/" | "\\", useTildePrefix: boolean }} AddressCompletionSeed
 * @typedef {{ candidates: Array<string>, completedValue: string | null, index: number }} AddressCompletionResult
 * @typedef {{ isDir?: boolean, name?: string, path?: string, trashId?: string | null }} CompletionDirectoryEntry
 * @typedef {{ kind: "invalid" | "outside_vault" | "system" | "vault", path: string | null }} LocalPathLinkCandidate
 * @typedef {{ path: string | null }} SessionRestorePlan
 * @typedef {{
 *   dispose: () => void,
 *   handleKey: (
 *       paneId: string,
 *       rawKey: unknown,
 *       rows: ReadonlyArray<TypeaheadRowInput>,
 *       currentCursorId: string | null | undefined
 *   ) => TypeaheadMatchResult,
 *   isTypeaheadKey: typeof isPrintableTypeaheadKey,
 *   reset: () => void,
 * }} TypeaheadController
 * @typedef {{ buffer: string, matchedPath: string | null }} TypeaheadMatchResult
 * @typedef {{ entry?: { name?: string, path?: string } | null, name?: string, path?: string }} TypeaheadRowInput
 */
