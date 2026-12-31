// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Desktop/vault breadcrumb builders, parent/join helpers, path normalization,
 * collision-free duplicate naming, and explicit re-exports of Layer-0 path security validators
 * for `stratomicon-files`.
 */

import {
    exceedsUtf8ByteLimit,
    isSafeVaultRelativePath,
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    MAX_SEGMENT_BYTES,
    measureUtf8ByteLength,
    POSIX_ROOT_ONLY_PATTERN,
    stripTrailingSystemSeparators,
    TRAILING_DOTS_AND_SPACES_PATTERN,
    TRAILING_SEPARATORS_PATTERN,
    WINDOWS_DRIVE_PATTERN,
} from "./file_browser_path_security.js";

const CONSECUTIVE_SLASHES_PATTERN = /\/{2,}/g;
const LEADING_SEPARATORS_PATTERN = /^[\\/]+/;
const TRAILING_SLASHES_PATTERN = /\/+$/;
const WINDOWS_DRIVE_OR_ROOT_PATTERN = /^[A-Za-z]:[\\/]?$/;
const WINDOWS_DRIVE_ROOT_PATTERN = /^[A-Za-z]:\/$/;

export const NATURAL_NAME_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const WINDOWS_DRIVE_ONLY_PATTERN = /^[A-Za-z]:$/;
export const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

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
    const occupied =
        options?.alreadyLowercaseSet === true && existingNames instanceof Set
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
    if (!cleanHome || !isTildeShorthand(trimmed)) {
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
 * Returns true when `candidatePath` equals `ancestorPath` or sits strictly inside `ancestorPath`.
 * @param {string} ancestorPath Potential ancestor directory path.
 * @param {string} candidatePath Candidate target path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @param {string} [_separator] Unused legacy separator parameter retained for caller compatibility.
 * @returns {boolean}
 */
export function isSameOrDescendantPath(ancestorPath, candidatePath, mode = "vault", _separator = "/") {
    if (typeof ancestorPath !== "string" || typeof candidatePath !== "string") {
        return false;
    }
    if (mode === "vault") {
        const normalizedAncestor = normalizePathForCompare(ancestorPath, "vault");
        const normalizedCandidate = normalizePathForCompare(candidatePath, "vault");
        if (normalizedAncestor === normalizedCandidate) {
            return true;
        }
        if (normalizedCandidate.length === 0) {
            return false;
        }
        if (normalizedAncestor.length === 0) {
            return true;
        }
        return (
            normalizedCandidate.length > normalizedAncestor.length &&
            normalizedCandidate.charCodeAt(normalizedAncestor.length) === 0x2f &&
            normalizedCandidate.startsWith(normalizedAncestor)
        );
    }
    const normalizedAncestor = normalizePathCompareKey(ancestorPath, "system");
    const normalizedCandidate = normalizePathCompareKey(candidatePath, "system");
    if (normalizedAncestor === normalizedCandidate) {
        return true;
    }
    if (normalizedAncestor.length === 0 || normalizedCandidate.length === 0) {
        return false;
    }
    const ancestorIsWindows = WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedAncestor);
    if (
        ancestorIsWindows !== WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedCandidate) ||
        normalizedAncestor.startsWith("/") !== normalizedCandidate.startsWith("/")
    ) {
        return false;
    }
    if (normalizedAncestor.endsWith("/")) {
        return normalizedCandidate.startsWith(normalizedAncestor);
    }
    return (
        normalizedCandidate.length > normalizedAncestor.length &&
        normalizedCandidate.charCodeAt(normalizedAncestor.length) === 0x2f &&
        normalizedCandidate.startsWith(normalizedAncestor)
    );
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
 * Infers `"system"` or `"vault"` path mode from a raw path string (`/` POSIX root, Windows drive
 * root, or `~` home shorthand resolve to `"system"`; all other paths resolve to `"vault"`).
 * @param {unknown} rawPath Candidate path string.
 * @returns {"system" | "vault"}
 */
export function resolvePathMode(rawPath) {
    if (typeof rawPath !== "string" || rawPath.length === 0) {
        return "vault";
    }
    return rawPath.startsWith("/") || WINDOWS_DRIVE_PATTERN.test(rawPath) || isTildeShorthand(rawPath)
        ? "system"
        : "vault";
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
    if (typeof relativePath !== "string" || !isStrictAbsoluteSystemPath(vaultPath)) {
        return null;
    }
    const cleanRoot = stripTrailingSeparatorsPreservingRoot(/** @type {string} */ (vaultPath));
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
    if (!isStrictAbsoluteSystemPath(resolved)) {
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
    if (!isStrictAbsoluteSystemPath(systemDirPath) || !isStrictAbsoluteSystemPath(vaultPath)) {
        return null;
    }
    const systemPath = /** @type {string} */ (systemDirPath);
    const rootPath = /** @type {string} */ (vaultPath);
    if (!WINDOWS_DRIVE_PATTERN.test(rootPath) && (systemPath.includes("\\") || rootPath.includes("\\"))) {
        return null;
    }
    const relativeSegments = resolveRelativeSystemSegments(systemPath, rootPath);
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
 * Strips a Windows drive-path `normalizedRoot` prefix from `normalizedEntry` case-insensitively by segments.
 * @param {string} normalizedEntry Forward-slash normalized entry path.
 * @param {string} normalizedRoot Forward-slash normalized root path.
 * @returns {string}
 */
export function stripCaseInsensitivePrefix(normalizedEntry, normalizedRoot) {
    if (!WINDOWS_DRIVE_PREFIX_PATTERN.test(normalizedEntry)) {
        return normalizedEntry;
    }
    const rootParts = normalizedRoot.split("/").filter(Boolean);
    const entryParts = normalizedEntry.split("/").filter(Boolean);
    if (!matchesSystemPrefixSegments(entryParts, rootParts, true)) {
        return normalizedEntry;
    }
    return entryParts.slice(rootParts.length).join("/");
}

/**
 * Strips trailing path separators while preserving POSIX `"/"` and Windows drive roots (`"C:\\"` / `"C:/"`).
 * @param {unknown} rawPath Candidate directory path.
 * @returns {string}
 */
export function stripTrailingSeparatorsPreservingRoot(rawPath) {
    return stripTrailingSystemSeparators(String(rawPath ?? "").trim());
}

/**
 * Formats one duplicate filename candidate guaranteed to fit within `MAX_SEGMENT_BYTES` UTF-8 bytes
 * and avoid trailing dots/spaces.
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
    const copyTagBytes = measureUtf8ByteLength(copyTag);
    const suffixBytes = measureUtf8ByteLength(suffix);
    if (copyTagBytes + suffixBytes <= MAX_SEGMENT_BYTES) {
        const truncatedStem = truncateUtf8ByCodePoints(stem, MAX_SEGMENT_BYTES - copyTagBytes - suffixBytes);
        return truncatedStem.length > 0
            ? `${truncatedStem}${copyTag}${suffix}`
            : `${copyTag.trimStart()}${suffix}`;
    }
    const cleanTag = copyTag.trimStart();
    const cleanTagBytes = measureUtf8ByteLength(cleanTag);
    const cleanedSuffix = truncateUtf8ByCodePoints(suffix, MAX_SEGMENT_BYTES - cleanTagBytes).replace(
        TRAILING_DOTS_AND_SPACES_PATTERN,
        ""
    );
    const safeSuffix = cleanedSuffix === "." ? "" : cleanedSuffix;
    return `${cleanTag}${safeSuffix}`;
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
    const firstSegment =
        nextSlash >= 0 ? cleanedDescendant.slice(prefix.length, nextSlash) : cleanedDescendant.slice(prefix.length);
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
