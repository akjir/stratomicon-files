// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure path security validators, desktop/vault breadcrumb builders, parent/join helpers,
 * collision-free duplicate naming, and control/BiDi sanitization for `stratomicon-files`.
 */

const CONSECUTIVE_SLASHES_PATTERN = /\/{2,}/g;
const INTERNAL_METADATA_DIR = ".stratomicon";
const LEADING_DOUBLE_SEPARATOR_PATTERN = /^[\\/]{2}/;
const LEADING_SEPARATORS_PATTERN = /^[\\/]+/;
const MAX_PATH_BYTES = 256;
const MAX_PATH_SEGMENTS = 32;
const MAX_SEGMENT_BYTES = 255;
const MAX_SYSTEM_PATH_BYTES = 4096;
const POSIX_ROOT_ONLY_PATTERN = /^\/+$/;
const TRAILING_DOTS_AND_SPACES_PATTERN = /[\s.]+$/;
const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;
const TRAILING_WHITESPACE_PATTERN = /\s$/;
const UTF8_ENCODER = new TextEncoder();
const WINDOWS_DRIVE_ONLY_PATTERN = /^[A-Za-z]:$/;
const WINDOWS_DRIVE_OR_ROOT_PATTERN = /^[A-Za-z]:[\\/]?$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;
const WINDOWS_DRIVE_ROOT_PATTERN = /^[A-Za-z]:\/$/;
const WINDOWS_DRIVE_ROOT_TRAILING_PATTERN = /^[A-Za-z]:[\\/]+$/;
const WINDOWS_ILLEGAL_CHARS_PATTERN = /[<>:"|?*]/;
const WINDOWS_RESERVED_DEVICE_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/**
 * Splits a vault or system directory path into clickable Folio-style breadcrumb segments.
 * @param {string} rawPath Current directory path.
 * @param {{ homeLabel?: string, homePath?: string, mode?: "system" | "vault", separator?: string }} [options] Path context.
 * @returns {Array<{ label: string, path: string }>}
 */
export function buildBreadcrumbSegments(rawPath, options = {}) {
    const mode = options.mode === "system" ? "system" : "vault";
    const homePath = typeof options.homePath === "string" ? options.homePath : "";
    const homeLabel = options.homeLabel || (mode === "system" ? "~" : "Vault");
    const separator = options.separator === "\\" ? "\\" : "/";
    return mode === "vault"
        ? buildBreadcrumbTrail(homeLabel, "", rawPath ? rawPath.split("/").filter(Boolean) : [], "vault", "/")
        : buildSystemBreadcrumbs(rawPath, homePath, homeLabel, separator);
}

/**
 * Generates a collision-free duplicate filename (`notes copy.nom`, `notes copy 2.nom`)
 * bounded to 255 UTF-8 bytes without colliding across same-millisecond calls.
 * @param {string} originalName Original file or folder name.
 * @param {Iterable<string>} existingNames Existing sibling entry names.
 * @param {{ alreadyLowercaseSet?: boolean }} [options] Optional pre-lowercased set hint.
 * @returns {string}
 */
export function buildUniqueCopyName(originalName, existingNames, options = {}) {
    const occupied = options?.alreadyLowercaseSet === true && existingNames instanceof Set
        ? existingNames
        : buildLowercaseNameSet(existingNames);
    const { extension, stem } = splitNameStemAndExtension(originalName);
    const suffix = extension ? `.${extension}` : "";
    const firstCandidate = buildBoundedCopyCandidate(stem, " copy", suffix);
    if (!occupied.has(firstCandidate.toLowerCase())) {
        return firstCandidate;
    }
    const maxCounter = Math.max(999, occupied.size + 2);
    for (let counter = 2; counter <= maxCounter; counter += 1) {
        const candidate = buildBoundedCopyCandidate(stem, ` copy ${counter}`, suffix);
        if (!occupied.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return buildBoundedCopyCandidate(stem, ` copy ${maxCounter + 1}`, suffix);
}

/**
 * Expands a leading `~`, `~/...`, or `~\...` shorthand against `homePath` using `separator`.
 * Preserves POSIX `"/"` and Windows drive roots (`"C:\\"` / `"C:/"`) without doubling separators.
 * @param {string} rawPath Candidate user-entered system path.
 * @param {string} homePath Resolved absolute home directory path.
 * @param {"/" | "\\"} [separator] Native platform separator.
 * @returns {string}
 */
export function expandHomeShorthand(rawPath, homePath, separator = "/") {
    const trimmed = String(rawPath ?? "").trim();
    const cleanHome = stripTrailingSeparatorsPreservingRoot(homePath);
    const isTildePath = trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\");
    if (!cleanHome || !isTildePath) {
        return trimmed;
    }
    const remainder = trimmed.length === 1 ? "" : trimmed.slice(2).replace(LEADING_SEPARATORS_PATTERN, "");
    if (remainder.length === 0) {
        return cleanHome;
    }
    const normalizedTail = separator === "\\" ? remainder.replace(/\//g, "\\") : remainder.replace(/\\/g, "/");
    const joiner = cleanHome.endsWith("/") || cleanHome.endsWith("\\") ? "" : separator;
    return `${cleanHome}${joiner}${normalizedTail}`;
}

/**
 * Extracts the final non-empty basename segment from a path after stripping trailing separators.
 * @param {unknown} rawPath Source path.
 * @returns {string}
 */
export function extractBasename(rawPath) {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return "";
    }
    const stripped = rawPath.replace(TRAILING_SEPARATORS_PATTERN, "");
    if (stripped.length === 0) {
        return "/";
    }
    const lastSeparatorIndex = Math.max(stripped.lastIndexOf("/"), stripped.lastIndexOf("\\"));
    return lastSeparatorIndex >= 0 ? stripped.slice(lastSeparatorIndex + 1) : stripped;
}

/**
 * Formats a concise display title for a workspace tab from its location descriptor.
 * @param {UiWorkspaceLocation | UiWorkspaceLocationInput | { data?: { path?: string } | null, key?: string, kind?: string, path?: string, title?: string } | null | undefined} location Tab location.
 * @param {string} [homeLabel] Fallback root label.
 * @returns {string}
 */
export function extractLocationTitle(location, homeLabel = "Vault") {
    if (location?.kind === "recents") {
        return "Recents";
    }
    if (location?.kind === "trash") {
        return "Trash";
    }
    const rawPath = getLocationPath(location).trim();
    if (rawPath.length === 0) {
        return homeLabel;
    }
    const stripped = rawPath.replace(TRAILING_SEPARATORS_PATTERN, "");
    if (WINDOWS_DRIVE_ONLY_PATTERN.test(stripped)) {
        return `${stripped}\\`;
    }
    return extractBasename(rawPath) || homeLabel;
}

/**
 * Extracts a lowercase extension without leading dot (`""` for non-strings, dotfiles, or extensionless files).
 * @param {unknown} fileName Base filename.
 * @returns {string}
 */
export function extractLowercaseExtension(fileName) {
    if (typeof fileName !== "string") {
        return "";
    }
    const dotIndex = fileName.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
        return "";
    }
    return fileName.slice(dotIndex + 1).toLowerCase();
}

/**
 * Extracts the normalized directory path stored in a `UiWorkspaceLocation` (or legacy `{ path }` descriptor).
 * @param {UiWorkspaceLocation | UiWorkspaceLocationInput | { data?: { path?: string } | null, key?: string, kind?: string, path?: string } | null | undefined} location Workspace location descriptor.
 * @returns {string}
 */
export function getLocationPath(location) {
    if (!location || typeof location !== "object") {
        return "";
    }
    const dataRecord = /** @type {{ path?: unknown } | null | undefined} */ (location.data);
    if (typeof dataRecord?.path === "string") {
        return dataRecord.path;
    }
    const legacyPath = /** @type {{ path?: unknown }} */ (location).path;
    if (typeof legacyPath === "string") {
        return legacyPath;
    }
    const isDirectoryOrUnset = location.kind === undefined || location.kind === "directory";
    return isDirectoryOrUnset && typeof location.key === "string" ? location.key : "";
}

/**
 * Returns the parent directory path, or `null` when already at the root.
 * @param {string} rawPath Current path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @returns {string | null}
 */
export function getParentPath(rawPath, mode = "vault") {
    const trimmed = String(rawPath ?? "").trim();
    if (mode === "vault") {
        const normalizedVault = trimmed.replace(TRAILING_SLASHES_PATTERN, "");
        if (normalizedVault.length === 0) {
            return null;
        }
        const slashIndex = normalizedVault.lastIndexOf("/");
        return slashIndex >= 0 ? normalizedVault.slice(0, slashIndex) : "";
    }
    if (trimmed === "/" || trimmed.length === 0 || WINDOWS_DRIVE_OR_ROOT_PATTERN.test(trimmed)) {
        return null;
    }
    const separator = trimmed.includes("\\") ? "\\" : "/";
    const normalized = trimmed.replace(TRAILING_SEPARATORS_PATTERN, "");
    const lastSeparatorIndex = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
    if (lastSeparatorIndex < 0) {
        return null;
    }
    if (lastSeparatorIndex === 0) {
        return "/";
    }
    const parent = normalized.slice(0, lastSeparatorIndex);
    return WINDOWS_DRIVE_ONLY_PATTERN.test(parent) ? `${parent}${separator}` : parent;
}

/**
 * Returns true when `candidate` is a valid cross-platform single filename or folder name segment (`<= 255` UTF-8 bytes).
 * @param {unknown} candidate Raw segment text.
 * @returns {boolean}
 */
export function isSafeSingleSegment(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("/")) {
        return false;
    }
    if (hasUnpairedSurrogate(candidate) || exceedsUtf8ByteLimit(candidate, MAX_SEGMENT_BYTES)) {
        return false;
    }
    return !WINDOWS_ILLEGAL_CHARS_PATTERN.test(candidate) && isSafeVaultRelativePath(candidate);
}

/**
 * Validates a desktop Windows or Linux absolute path free of traversal, UNC, ADS, NUL, lone surrogates, and BiDi/control chars.
 * @param {unknown} candidate Candidate desktop path.
 * @returns {boolean}
 */
export function isSafeSystemPath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || hasUnpairedSurrogate(candidate)) {
        return false;
    }
    if (
        exceedsUtf8ByteLimit(candidate, MAX_SYSTEM_PATH_BYTES) ||
        candidate.trim() !== candidate ||
        LEADING_DOUBLE_SEPARATOR_PATTERN.test(candidate) ||
        hasForbiddenControlOrBidi(candidate)
    ) {
        return false;
    }
    const isPosix =
        candidate.startsWith("/") || candidate === "~" || candidate.startsWith("~/") || candidate.startsWith("~\\");
    const isWindows = WINDOWS_DRIVE_PATTERN.test(candidate);
    if (!isPosix && !isWindows) {
        return false;
    }
    const remainder = isWindows ? candidate.slice(2) : candidate;
    return !(isWindows && remainder.includes(":")) && !remainder.split(/[\\/]/).filter(Boolean).some(isInvalidSystemSegment);
}

/**
 * Validates a clean vault-relative path free of traversal, controls, lone surrogates, encoded slashes, reserved devices, and `.stratomicon`.
 * @param {unknown} candidate Candidate relative path.
 * @returns {boolean}
 */
export function isSafeVaultRelativePath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || hasUnpairedSurrogate(candidate)) {
        return false;
    }
    if (
        exceedsUtf8ByteLimit(candidate, MAX_PATH_BYTES) ||
        candidate.trim() !== candidate ||
        candidate.startsWith("/") ||
        candidate.endsWith("/") ||
        hasUnsafeVaultPathCharacters(candidate)
    ) {
        return false;
    }
    return areVaultSegmentsSafe(candidate.split("/"));
}

/**
 * Returns true when `candidatePath` equals `ancestorPath` or sits strictly inside `ancestorPath`.
 * @param {string} ancestorPath Potential ancestor directory path.
 * @param {string} candidatePath Candidate target path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @param {string} [separator] Native separator for system paths.
 * @returns {boolean}
 */
export function isSameOrDescendantPath(ancestorPath, candidatePath, mode = "vault", separator = "/") {
    if (typeof ancestorPath !== "string" || typeof candidatePath !== "string") {
        return false;
    }
    if (normalizePathCompareKey(ancestorPath, mode) === normalizePathCompareKey(candidatePath, mode)) {
        return true;
    }
    return resolveImmediateChildPath(candidatePath, ancestorPath, mode, separator) !== null;
}

/**
 * Returns true when `text` is a well-formed Unicode string with at most `maxScalars` scalar values.
 * @param {unknown} text Candidate string.
 * @param {number} maxScalars Maximum inclusive Unicode scalar count.
 * @returns {boolean}
 */
export function isWithinScalarLimit(text, maxScalars) {
    if (typeof text !== "string" || typeof maxScalars !== "number" || !Number.isFinite(maxScalars) || maxScalars < 0) {
        return false;
    }
    const scalarCount = text.length <= maxScalars * 2 ? countUnicodeScalars(text) : -1;
    return scalarCount >= 0 && scalarCount <= maxScalars;
}

/**
 * Joins a parent directory path and validated child segment using the appropriate separator.
 * @param {string} parentPath Parent directory path.
 * @param {string} childName Single child segment.
 * @param {"system" | "vault"} [mode] Path mode.
 * @param {string} [separator] Explicit separator for system paths.
 * @returns {string}
 */
export function joinDirectoryPath(parentPath, childName, mode = "vault", separator = "/") {
    if (mode === "vault") {
        return parentPath.length > 0 ? `${parentPath}/${childName}` : childName;
    }
    const effectiveSeparator = separator === "\\" || parentPath.includes("\\") ? "\\" : "/";
    return parentPath.endsWith("/") || parentPath.endsWith("\\")
        ? `${parentPath}${childName}`
        : `${parentPath}${effectiveSeparator}${childName}`;
}

/**
 * Normalizes a path into a canonical comparison key, folding Windows drive paths case-insensitively.
 * @param {string} rawPath Raw directory or file path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @returns {string}
 */
export function normalizePathCompareKey(rawPath, mode = "vault") {
    const normalized = normalizePathForCompare(rawPath, mode);
    return mode === "system" && WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized)
        ? normalized.toLowerCase()
        : normalized;
}

/**
 * Normalizes a vault or system path into a canonical slash form for reliable equality comparisons.
 * @param {string} rawPath Raw directory or file path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @returns {string}
 */
export function normalizePathForCompare(rawPath, mode = "vault") {
    const trimmed = String(rawPath ?? "").trim();
    return mode === "vault"
        ? trimmed.replace(CONSECUTIVE_SLASHES_PATTERN, "/").replace(/^\/+|\/+$/g, "")
        : normalizeSystemComparisonPath(trimmed);
}

/**
 * Resolves the immediate child directory path inside `ancestorPath` along `descendantPath`,
 * or `null` when `descendantPath` is not strictly inside `ancestorPath`.
 * @param {string} descendantPath Departed child or deeper descendant directory path.
 * @param {string} ancestorPath Destination ancestor directory path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @param {string} [separator] Native separator for system paths.
 * @returns {string | null}
 */
export function resolveImmediateChildPath(descendantPath, ancestorPath, mode = "vault", separator = "/") {
    if (typeof descendantPath !== "string" || typeof ancestorPath !== "string") {
        return null;
    }
    return mode === "vault"
        ? resolveVaultImmediateChild(descendantPath.trim(), ancestorPath.trim())
        : resolveSystemImmediateChild(descendantPath.trim(), ancestorPath.trim(), separator);
}

/**
 * Resolves a validated absolute desktop path from a vault-relative path (`""` for vault root)
 * anchored strictly inside `vaultPath`, returning `null` if either path is unsafe or escapes `vaultPath`.
 * @param {unknown} relativePath Vault-relative path (`""` for vault root).
 * @param {unknown} vaultPath Active Stratomicon vault root path.
 * @param {"/" | "\\"} [separator] Native platform path separator.
 * @returns {string | null}
 */
export function resolveSystemPathFromVaultRelativePath(relativePath, vaultPath, separator = "/") {
    if (typeof relativePath !== "string" || !isSafeSystemPath(vaultPath)) {
        return null;
    }
    const rootPath = /** @type {string} */ (vaultPath);
    if (rootPath === "~" || rootPath.startsWith("~/") || rootPath.startsWith("~\\")) {
        return null;
    }
    const cleanRoot = stripTrailingSeparatorsPreservingRoot(rootPath);
    if (relativePath.length === 0) {
        return cleanRoot || null;
    }
    if (!isSafeVaultRelativePath(relativePath)) {
        return null;
    }
    const effectiveSeparator = separator === "\\" || cleanRoot.includes("\\") ? "\\" : "/";
    const segments = relativePath.split("/");
    let resolved = cleanRoot;
    for (const segment of segments) {
        resolved = joinDirectoryPath(resolved, segment, "system", effectiveSeparator);
    }
    if (!isSafeSystemPath(resolved)) {
        return null;
    }
    return resolveVaultRelativePathFromSystemPath(resolved, cleanRoot) === relativePath ? resolved : null;
}

/**
 * Resolves a validated vault-relative directory path when desktop `systemDirPath` equals `vaultPath`
 * (`""`) or resides strictly inside `vaultPath`, returning `null` for out-of-vault or hidden/unsafe paths.
 * @param {unknown} systemDirPath Absolute desktop directory path.
 * @param {unknown} vaultPath Active Stratomicon vault root path.
 * @returns {string | null}
 */
export function resolveVaultDirRelativePathFromSystemPath(systemDirPath, vaultPath) {
    if (!isSafeSystemPath(systemDirPath) || !isSafeSystemPath(vaultPath)) {
        return null;
    }
    const candidatePath = /** @type {string} */ (systemDirPath);
    const rootPath = /** @type {string} */ (vaultPath);
    if (
        candidatePath === "~" ||
        candidatePath.startsWith("~/") ||
        candidatePath.startsWith("~\\") ||
        rootPath === "~" ||
        rootPath.startsWith("~/") ||
        rootPath.startsWith("~\\")
    ) {
        return null;
    }
    const relativeSegments = resolveRelativeSystemSegments(candidatePath, rootPath);
    if (!relativeSegments) {
        return null;
    }
    if (relativeSegments.length === 0) {
        return "";
    }
    if (relativeSegments.some((segment) => segment.startsWith("."))) {
        return null;
    }
    const relativePath = relativeSegments.join("/");
    return isSafeVaultRelativePath(relativePath) ? relativePath : null;
}

/**
 * Resolves a validated vault-relative path when desktop `systemPath` resides strictly inside `vaultPath`,
 * returning `null` for out-of-vault paths, the vault root itself, unexpanded tildes, or unsafe vault segments.
 * @param {unknown} systemPath Absolute desktop file path.
 * @param {unknown} vaultPath Active Stratomicon vault root path.
 * @returns {string | null}
 */
export function resolveVaultRelativePathFromSystemPath(systemPath, vaultPath) {
    const relative = resolveVaultDirRelativePathFromSystemPath(systemPath, vaultPath);
    return relative !== null && relative.length > 0 ? relative : null;
}

/**
 * Strips C0/DEL/C1 control and Unicode BiDi override code units from untrusted text,
 * stopping early once `maxLength` safe characters are collected.
 * @param {unknown} text Raw text.
 * @param {number} [maxLength] Optional upper bound on retained characters.
 * @returns {string}
 */
export function stripControlCharacters(text, maxLength = Infinity) {
    const limit = typeof maxLength === "number" && !Number.isNaN(maxLength) ? maxLength : Infinity;
    if (typeof text !== "string" || text.length === 0 || limit <= 0) {
        return "";
    }
    let result = "";
    for (let index = 0; index < text.length && result.length < limit; index += 1) {
        if (!isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
            result += text[index];
        }
    }
    return result;
}

/**
 * Checks whether all vault-relative path segments satisfy containment, reserved-device, and internal-dir rules.
 * @param {Array<string>} segments Split path segments.
 * @returns {boolean}
 */
function areVaultSegmentsSafe(segments) {
    if (segments.length === 0 || segments.length > MAX_PATH_SEGMENTS) {
        return false;
    }
    for (const segment of segments) {
        if (
            segment.length === 0 || segment.endsWith(".") || TRAILING_WHITESPACE_PATTERN.test(segment) ||
            isInvalidSystemSegment(segment) || isWindowsReservedDeviceName(segment)
        ) {
            return false;
        }
        if (segment.trim().replace(TRAILING_DOTS_AND_SPACES_PATTERN, "").toLowerCase() === INTERNAL_METADATA_DIR) {
            return false;
        }
    }
    return true;
}

/**
 * Formats one duplicate filename candidate guaranteed to fit within `MAX_SEGMENT_BYTES` UTF-8 bytes.
 * @param {string} stem Base filename stem.
 * @param {string} copyTag Copy marker suffix (e.g. `" copy"`, `" copy 2"`).
 * @param {string} suffix Optional leading-dot extension suffix.
 * @returns {string}
 */
function buildBoundedCopyCandidate(stem, copyTag, suffix) {
    const candidate = `${stem}${copyTag}${suffix}`;
    if (!exceedsUtf8ByteLimit(candidate, MAX_SEGMENT_BYTES)) {
        return candidate;
    }
    const copyTagBytes = UTF8_ENCODER.encode(copyTag).length;
    const suffixBytes = UTF8_ENCODER.encode(suffix).length;
    if (copyTagBytes + suffixBytes <= MAX_SEGMENT_BYTES) {
        const truncatedStem = truncateUtf8ByCodePoints(stem, MAX_SEGMENT_BYTES - copyTagBytes - suffixBytes);
        return truncatedStem.length > 0
            ? `${truncatedStem}${copyTag}${suffix}`
            : `${copyTag.trimStart()}${suffix}`;
    }
    const cleanTag = copyTag.trimStart();
    const cleanTagBytes = UTF8_ENCODER.encode(cleanTag).length;
    return `${cleanTag}${truncateUtf8ByCodePoints(suffix, MAX_SEGMENT_BYTES - cleanTagBytes)}`;
}

/**
 * Builds a breadcrumb array starting from `(rootLabel, rootPath)` by joining each `segments` entry.
 * @param {string} rootLabel First breadcrumb label.
 * @param {string} rootPath First breadcrumb path.
 * @param {ReadonlyArray<string>} segments Trailing directory segments.
 * @param {"system" | "vault"} mode Path mode.
 * @param {"/" | "\\"} separator Platform separator.
 * @returns {Array<{ label: string, path: string }>}
 */
function buildBreadcrumbTrail(rootLabel, rootPath, segments, mode, separator) {
    const crumbs = [{ label: rootLabel, path: rootPath }];
    let running = rootPath;
    for (const segment of segments) {
        running = joinDirectoryPath(running, segment, mode, separator);
        crumbs.push({ label: segment, path: running });
    }
    return crumbs;
}

/**
 * Builds a lowercased `Set<string>` from an arbitrary iterable of sibling entry names.
 * @param {Iterable<string>} existingNames Existing sibling entry names.
 * @returns {Set<string>}
 */
function buildLowercaseNameSet(existingNames) {
    const occupied = new Set();
    for (const name of existingNames) {
        occupied.add(String(name).toLowerCase());
    }
    return occupied;
}

/**
 * Builds breadcrumbs for Linux/Windows desktop system paths, expanding `~` and collapsing `homePath`.
 * @param {string} rawPath Absolute or tilde-prefixed system path.
 * @param {string} homePath User home directory path.
 * @param {string} homeLabel Display label for home (`"~"`).
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {Array<{ label: string, path: string }>}
 */
function buildSystemBreadcrumbs(rawPath, homePath, homeLabel, separator) {
    const expandedPath = expandHomeShorthand(rawPath, homePath, separator);
    const homeCrumbs = buildSystemHomeBreadcrumbs(expandedPath, homePath, homeLabel, separator);
    if (homeCrumbs !== null) {
        return homeCrumbs;
    }
    const isWindows = WINDOWS_DRIVE_PATTERN.test(expandedPath);
    const root = isWindows ? `${expandedPath.slice(0, 2)}${separator}` : "/";
    const effectiveSeparator = isWindows ? separator : "/";
    const tail = isWindows ? expandedPath.slice(2) : expandedPath;
    return buildBreadcrumbTrail(root, root, tail.split(/[\\/]/).filter(Boolean), "system", effectiveSeparator);
}

/**
 * Builds home-collapsed system breadcrumbs when `expandedPath` equals or sits inside `homePath`, or returns `null`.
 * @param {string} expandedPath Tilde-expanded system path.
 * @param {string} homePath User home directory path.
 * @param {string} homeLabel Display label for home (`"~"`).
 * @param {"/" | "\\"} separator Platform path separator.
 * @returns {Array<{ label: string, path: string }> | null}
 */
function buildSystemHomeBreadcrumbs(expandedPath, homePath, homeLabel, separator) {
    const normalizedHome = stripTrailingSeparatorsPreservingRoot(homePath);
    if (normalizedHome.length === 0) {
        return null;
    }
    const relativeSegments = resolveRelativeSystemSegments(expandedPath, normalizedHome);
    if (relativeSegments === null) {
        return null;
    }
    return buildBreadcrumbTrail(homeLabel, normalizedHome, relativeSegments, "system", separator);
}

/**
 * Counts Unicode scalar values in `text`, returning `-1` if any unpaired UTF-16 surrogate appears.
 * @param {string} text Candidate string.
 * @returns {number}
 */
function countUnicodeScalars(text) {
    let scalarCount = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0xd800 || code > 0xdfff) {
            scalarCount += 1;
            continue;
        }
        const nextCode = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
        if (code > 0xdbff || nextCode < 0xdc00 || nextCode > 0xdfff) {
            return -1;
        }
        index += 1;
        scalarCount += 1;
    }
    return scalarCount;
}

/**
 * Checks whether `text` exceeds `maxBytes` when UTF-8 encoded without allocating on obvious bounds.
 * @param {string} text Candidate string.
 * @param {number} maxBytes Maximum inclusive UTF-8 byte count.
 * @returns {boolean}
 */
function exceedsUtf8ByteLimit(text, maxBytes) {
    if (text.length > maxBytes) {
        return true;
    }
    return text.length * 3 > maxBytes && UTF8_ENCODER.encode(text).length > maxBytes;
}

/**
 * Returns true when any code unit in `text` is a forbidden control or BiDi override scalar.
 * @param {string} text Candidate string.
 * @returns {boolean}
 */
function hasForbiddenControlOrBidi(text) {
    for (let index = 0; index < text.length; index += 1) {
        if (isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
            return true;
        }
    }
    return false;
}

/**
 * Returns true when `text` contains any lone UTF-16 high or low surrogate code unit.
 * @param {string} text Candidate string.
 * @returns {boolean}
 */
function hasUnpairedSurrogate(text) {
    return countUnicodeScalars(text) < 0;
}

/**
 * Checks whether a vault-relative path contains disallowed characters or percent-encoded slashes.
 * @param {string} candidate Candidate path.
 * @returns {boolean}
 */
function hasUnsafeVaultPathCharacters(candidate) {
    const lowered = candidate.toLowerCase();
    return (
        lowered.includes("%2f") || lowered.includes("%5c") ||
        candidate.includes("\\") || candidate.includes(":") ||
        hasForbiddenControlOrBidi(candidate)
    );
}

/**
 * Returns true when `code` is C0/DEL/C1 control or Unicode BiDi override/isolate.
 * @param {number} code UTF-16 code unit.
 * @returns {boolean}
 */
function isForbiddenControlOrBidiCode(code) {
    return (
        code <= 0x1f || (code >= 0x7f && code <= 0x9f) ||
        code === 0x061c || code === 0x200e || code === 0x200f ||
        (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
    );
}

/**
 * Returns true when a system path segment resolves to empty, `.`, or `..` after trimming spaces and trailing dots.
 * @param {string} segment Individual system path segment.
 * @returns {boolean}
 */
function isInvalidSystemSegment(segment) {
    const stripped = segment.trim().replace(TRAILING_DOTS_AND_SPACES_PATTERN, "");
    return stripped.length === 0 || stripped === "." || stripped === "..";
}

/**
 * Returns true when `segment` matches a Windows reserved DOS device name (bare or before its first `.`).
 * @param {string} segment Candidate path segment.
 * @returns {boolean}
 */
function isWindowsReservedDeviceName(segment) {
    const firstDot = segment.indexOf(".");
    const base = (firstDot >= 0 ? segment.slice(0, firstDot) : segment).trim();
    return WINDOWS_RESERVED_DEVICE_PATTERN.test(base);
}

/**
 * Returns true when `pathSegments` starts with `prefixSegments` under case-sensitive or case-insensitive matching.
 * @param {ReadonlyArray<string>} pathSegments Target path segments.
 * @param {ReadonlyArray<string>} prefixSegments Required prefix segments.
 * @param {boolean} caseInsensitive Whether comparison folds ASCII/Unicode case.
 * @returns {boolean}
 */
function matchesSystemPrefixSegments(pathSegments, prefixSegments, caseInsensitive) {
    if (pathSegments.length < prefixSegments.length) {
        return false;
    }
    for (let index = 0; index < prefixSegments.length; index += 1) {
        const left = caseInsensitive ? pathSegments[index].toLowerCase() : pathSegments[index];
        const right = caseInsensitive ? prefixSegments[index].toLowerCase() : prefixSegments[index];
        if (left !== right) {
            return false;
        }
    }
    return true;
}

/**
 * Normalizes a system path into collapsed forward-slash comparison form while preserving POSIX and drive roots.
 * @param {string} rawPath Raw absolute system path.
 * @returns {string}
 */
function normalizeSystemComparisonPath(rawPath) {
    const slashed = rawPath.replace(/\\/g, "/").replace(CONSECUTIVE_SLASHES_PATTERN, "/");
    if (POSIX_ROOT_ONLY_PATTERN.test(slashed)) {
        return "/";
    }
    if (WINDOWS_DRIVE_ROOT_PATTERN.test(slashed) || WINDOWS_DRIVE_ONLY_PATTERN.test(slashed)) {
        return `${slashed[0].toUpperCase()}:/`;
    }
    const trimmed = slashed.replace(TRAILING_SLASHES_PATTERN, "");
    return WINDOWS_DRIVE_PREFIX_PATTERN.test(trimmed) ? `${trimmed[0].toUpperCase()}${trimmed.slice(1)}` : trimmed;
}

/**
 * Returns the trailing segments of `candidatePath` relative to `ancestorPath`, or `null` when unrelated.
 * @param {string} candidatePath Candidate desktop system path.
 * @param {string} ancestorPath Ancestor desktop system path.
 * @returns {Array<string> | null}
 */
function resolveRelativeSystemSegments(candidatePath, ancestorPath) {
    const normalizedCandidate = normalizeSystemComparisonPath(candidatePath);
    const normalizedAncestor = normalizeSystemComparisonPath(ancestorPath);
    const caseInsensitive = WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedAncestor);
    if (
        caseInsensitive !== WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedCandidate) ||
        normalizedAncestor.startsWith("/") !== normalizedCandidate.startsWith("/")
    ) {
        return null;
    }
    const ancestorSegments = normalizedAncestor.split("/").filter(Boolean);
    const candidateSegments = normalizedCandidate.split("/").filter(Boolean);
    if (!matchesSystemPrefixSegments(candidateSegments, ancestorSegments, caseInsensitive)) {
        return null;
    }
    return candidateSegments.slice(ancestorSegments.length);
}

/**
 * Resolves the immediate child directory inside a desktop system `ancestorPath`, preserving original child casing.
 * @param {string} descendantPath Trimmed descendant path.
 * @param {string} ancestorPath Trimmed ancestor path.
 * @param {string} separator Platform separator.
 * @returns {string | null}
 */
function resolveSystemImmediateChild(descendantPath, ancestorPath, separator) {
    if (descendantPath.length === 0 || ancestorPath.length === 0) {
        return null;
    }
    const relativeSegments = resolveRelativeSystemSegments(descendantPath, ancestorPath);
    if (!relativeSegments || relativeSegments.length === 0) {
        return null;
    }
    const effectiveSeparator =
        separator === "\\" || ancestorPath.includes("\\") || descendantPath.includes("\\") ? "\\" : "/";
    const cleanedAncestor = WINDOWS_DRIVE_ROOT_PATTERN.test(normalizeSystemComparisonPath(ancestorPath))
        ? `${ancestorPath.slice(0, 2)}${effectiveSeparator}`
        : stripTrailingSeparatorsPreservingRoot(ancestorPath);
    return joinDirectoryPath(cleanedAncestor, relativeSegments[0], "system", effectiveSeparator);
}

/**
 * Resolves the immediate child directory inside a vault-relative `ancestorPath`.
 * @param {string} descendantPath Trimmed vault descendant path.
 * @param {string} ancestorPath Trimmed vault ancestor path.
 * @returns {string | null}
 */
function resolveVaultImmediateChild(descendantPath, ancestorPath) {
    const cleanedDescendant = normalizePathForCompare(descendantPath, "vault");
    const cleanedAncestor = normalizePathForCompare(ancestorPath, "vault");
    if (cleanedDescendant.length === 0) {
        return null;
    }
    if (cleanedAncestor.length === 0) {
        const slashIndex = cleanedDescendant.indexOf("/");
        return (slashIndex >= 0 ? cleanedDescendant.slice(0, slashIndex) : cleanedDescendant) || null;
    }
    const prefix = `${cleanedAncestor}/`;
    if (!cleanedDescendant.startsWith(prefix)) {
        return null;
    }
    const nextSlash = cleanedDescendant.indexOf("/", prefix.length);
    const firstSegment = nextSlash >= 0 ? cleanedDescendant.slice(prefix.length, nextSlash) : cleanedDescendant.slice(prefix.length);
    return firstSegment ? `${cleanedAncestor}/${firstSegment}` : null;
}

/**
 * Splits a base filename into stem and extension for duplicate naming.
 * @param {string} baseName Base file or folder name.
 * @returns {{ extension: string, stem: string }}
 */
function splitNameStemAndExtension(baseName) {
    const dotIndex = baseName.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === baseName.length - 1) {
        return { extension: "", stem: baseName };
    }
    return { extension: baseName.slice(dotIndex + 1), stem: baseName.slice(0, dotIndex) };
}

/**
 * Strips trailing path separators while preserving POSIX `"/"` and Windows drive roots (`"C:\\"` / `"C:/"`).
 * @param {unknown} rawPath Candidate directory path.
 * @returns {string}
 */
function stripTrailingSeparatorsPreservingRoot(rawPath) {
    const value = String(rawPath ?? "").trim();
    if (value.length === 0) {
        return "";
    }
    if (POSIX_ROOT_ONLY_PATTERN.test(value)) {
        return "/";
    }
    return WINDOWS_DRIVE_ROOT_TRAILING_PATTERN.test(value)
        ? value.slice(0, 3)
        : value.replace(TRAILING_SEPARATORS_PATTERN, "");
}

/**
 * Truncates `text` to at most `maxBytes` UTF-8 bytes along Unicode code-point boundaries.
 * @param {string} text Input string.
 * @param {number} maxBytes Maximum inclusive UTF-8 byte count.
 * @returns {string}
 */
function truncateUtf8ByCodePoints(text, maxBytes) {
    if (maxBytes <= 0 || text.length === 0) {
        return "";
    }
    if (!exceedsUtf8ByteLimit(text, maxBytes)) {
        return text;
    }
    let result = "";
    let usedBytes = 0;
    for (const character of text) {
        const charBytes = utf8ByteLengthForCodePoint(character.codePointAt(0) ?? 0);
        if (usedBytes + charBytes > maxBytes) {
            break;
        }
        result += character;
        usedBytes += charBytes;
    }
    return result;
}

/**
 * Computes the UTF-8 encoded byte length of one Unicode code point.
 * @param {number} codePoint Unicode scalar value or surrogate code unit.
 * @returns {number}
 */
function utf8ByteLengthForCodePoint(codePoint) {
    return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}
