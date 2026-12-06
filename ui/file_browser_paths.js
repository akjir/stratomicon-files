// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure path security validators, desktop/vault breadcrumb builders, parent/join helpers,
 * collision-free duplicate naming, and control/BiDi sanitization for `stratomicon-files`.
 */

const INTERNAL_METADATA_DIR = ".stratomicon";
const MAX_PATH_BYTES = 256;
const MAX_PATH_SEGMENTS = 32;
const MAX_SYSTEM_PATH_BYTES = 4096;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:(?:[\\/]|$)/;
const WINDOWS_DRIVE_ROOT_PATTERN = /^[A-Za-z]:\/$/;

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

    if (mode === "vault") {
        return buildVaultBreadcrumbs(rawPath, homeLabel);
    }
    return buildSystemBreadcrumbs(rawPath, homePath, homeLabel, separator);
}

/**
 * Generates a collision-free duplicate filename (`notes copy.nom`, `notes copy 2.nom`).
 * @param {string} baseName Original file or folder name.
 * @param {Iterable<string>} existingNames Existing sibling entry names.
 * @returns {string}
 */
export function buildUniqueCopyName(baseName, existingNames) {
    const occupied = new Set();
    for (const name of existingNames) {
        occupied.add(String(name).toLowerCase());
    }
    const { extension, stem } = splitNameStemAndExtension(baseName);
    const suffix = extension ? `.${extension}` : "";
    const firstCandidate = `${stem} copy${suffix}`;
    if (!occupied.has(firstCandidate.toLowerCase())) {
        return firstCandidate;
    }
    for (let counter = 2; counter <= 999; counter += 1) {
        const candidate = `${stem} copy ${counter}${suffix}`;
        if (!occupied.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return `${stem} copy ${Date.now()}${suffix}`;
}

/**
 * Expands a leading `~`, `~/...`, or `~\...` shorthand against `homePath` using `separator`.
 * @param {string} rawPath Candidate user-entered system path.
 * @param {string} homePath Resolved absolute home directory path.
 * @param {"/" | "\\"} [separator] Native platform separator.
 * @returns {string}
 */
export function expandHomeShorthand(rawPath, homePath, separator = "/") {
    const trimmed = String(rawPath ?? "").trim();
    const cleanHome = String(homePath ?? "").replace(/[\\/]+$/, "");
    if (!cleanHome) {
        return trimmed;
    }
    if (trimmed === "~") {
        return cleanHome;
    }
    if (!trimmed.startsWith("~/") && !trimmed.startsWith("~\\")) {
        return trimmed;
    }
    const remainder = trimmed.slice(2).replace(/^[\\/]+/, "");
    if (remainder.length === 0) {
        return cleanHome;
    }
    const normalizedTail = separator === "\\" ? remainder.replace(/\//g, "\\") : remainder.replace(/\\/g, "/");
    return `${cleanHome}${separator}${normalizedTail}`;
}

/**
 * Extracts a lowercase extension without leading dot (`""` for dotfiles or extensionless files).
 * @param {string} fileName Base filename.
 * @returns {string}
 */
export function extractLowercaseExtension(fileName) {
    const dotIndex = fileName.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
        return "";
    }
    return fileName.slice(dotIndex + 1).toLowerCase();
}

/**
 * Formats a concise display title for a workspace tab from its location descriptor.
 * @param {{ kind?: string, path?: string, title?: string }} location Tab location.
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
    const rawPath = typeof location?.path === "string" ? location.path.trim() : "";
    if (rawPath.length === 0) {
        return homeLabel;
    }
    const trimmed = rawPath.replace(/[\\/]+$/, "");
    if (trimmed.length === 0) {
        return "/";
    }
    if (/^[A-Za-z]:$/.test(trimmed)) {
        return `${trimmed}\\`;
    }
    const parts = trimmed.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? homeLabel;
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
        if (trimmed.length === 0) {
            return null;
        }
        const slashIndex = trimmed.lastIndexOf("/");
        return slashIndex >= 0 ? trimmed.slice(0, slashIndex) : "";
    }
    if (trimmed === "/" || trimmed.length === 0 || /^[A-Za-z]:[\\/]?$/.test(trimmed)) {
        return null;
    }
    const separator = trimmed.includes("\\") ? "\\" : "/";
    const normalized = trimmed.replace(/[\\/]+$/, "");
    const lastSep = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
    if (lastSep < 0) {
        return null;
    }
    if (lastSep === 0) {
        return "/";
    }
    const parent = normalized.slice(0, lastSep);
    return /^[A-Za-z]:$/.test(parent) ? `${parent}${separator}` : parent;
}

/**
 * Returns true when `candidate` is a valid single filename or folder name segment.
 * @param {unknown} candidate Raw segment text.
 * @returns {boolean}
 */
export function isSafeSingleSegment(candidate) {
    if (typeof candidate !== "string" || candidate.includes("/")) {
        return false;
    }
    return isSafeVaultRelativePath(candidate);
}

/**
 * Validates a desktop Windows or Linux absolute path free of traversal, NUL, and BiDi/control chars.
 * @param {unknown} candidate Candidate desktop path.
 * @returns {boolean}
 */
export function isSafeSystemPath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) {
        return false;
    }
    if (new TextEncoder().encode(candidate).length > MAX_SYSTEM_PATH_BYTES) {
        return false;
    }
    if (candidate.trim() !== candidate) {
        return false;
    }
    for (let index = 0; index < candidate.length; index += 1) {
        if (isForbiddenControlOrBidiCode(candidate.charCodeAt(index))) {
            return false;
        }
    }
    const isPosix =
        candidate.startsWith("/") ||
        candidate === "~" ||
        candidate.startsWith("~/") ||
        candidate.startsWith("~\\");
    const isWindows = WINDOWS_DRIVE_PATTERN.test(candidate);
    if (!isPosix && !isWindows) {
        return false;
    }
    const remainder = isWindows ? candidate.slice(2) : candidate;
    return !remainder
        .split(/[\\/]/)
        .filter(Boolean)
        .some((segment) => segment === "." || segment === "..");
}

/**
 * Validates a clean vault-relative path free of traversal, controls, encoded slashes, and `.stratomicon`.
 * @param {unknown} candidate Candidate relative path.
 * @returns {boolean}
 */
export function isSafeVaultRelativePath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) {
        return false;
    }
    if (new TextEncoder().encode(candidate).length > MAX_PATH_BYTES) {
        return false;
    }
    if (candidate.trim() !== candidate || candidate.startsWith("/") || candidate.endsWith("/")) {
        return false;
    }
    if (hasUnsafeVaultPathCharacters(candidate)) {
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
    const normalizedAncestor = normalizePathForCompare(ancestorPath, mode);
    const normalizedCandidate = normalizePathForCompare(candidatePath, mode);
    if (normalizedAncestor === normalizedCandidate) {
        return true;
    }
    return resolveImmediateChildPath(candidatePath, ancestorPath, mode, separator) !== null;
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
    const sep = separator === "\\" || parentPath.includes("\\") ? "\\" : "/";
    if (parentPath.endsWith("/") || parentPath.endsWith("\\")) {
        return `${parentPath}${childName}`;
    }
    return `${parentPath}${sep}${childName}`;
}

/**
 * Normalizes a vault or system path into a canonical slash form for reliable equality comparisons.
 * @param {string} rawPath Raw directory or file path.
 * @param {"system" | "vault"} [mode] Path mode.
 * @returns {string}
 */
export function normalizePathForCompare(rawPath, mode = "vault") {
    const trimmed = String(rawPath ?? "").trim();
    if (mode === "vault") {
        return trimmed.replace(/^\/+|\/+$/g, "");
    }
    return normalizeSystemComparisonPath(trimmed);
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
    if (mode === "vault") {
        return resolveVaultImmediateChild(descendantPath.trim(), ancestorPath.trim());
    }
    return resolveSystemImmediateChild(descendantPath.trim(), ancestorPath.trim(), separator);
}

/**
 * Strips C0/DEL/C1 control and Unicode BiDi override code units from untrusted text.
 * @param {string} text Raw text.
 * @returns {string}
 */
export function stripControlCharacters(text) {
    let result = "";
    for (let index = 0; index < text.length; index += 1) {
        if (!isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
            result += text[index];
        }
    }
    return result;
}

/**
 * Checks whether all vault-relative path segments satisfy containment and internal-dir rules.
 * @param {Array<string>} segments Split path segments.
 * @returns {boolean}
 */
function areVaultSegmentsSafe(segments) {
    if (segments.length === 0 || segments.length > MAX_PATH_SEGMENTS) {
        return false;
    }
    for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        if (segment.length === 0 || segment === "." || segment === "..") {
            return false;
        }
        if (index === 0 && segment.toLowerCase() === INTERNAL_METADATA_DIR) {
            return false;
        }
    }
    return true;
}

/**
 * Builds breadcrumbs for Linux/Windows desktop system paths, collapsing `homePath` into `~`.
 * @param {string} rawPath Absolute system path.
 * @param {string} homePath User home directory path.
 * @param {string} homeLabel Display label for home (`"~"`).
 * @param {string} separator Platform path separator.
 * @returns {Array<{ label: string, path: string }>}
 */
function buildSystemBreadcrumbs(rawPath, homePath, homeLabel, separator) {
    const normalizedHome = homePath.replace(/[\\/]+$/, "");
    const normalizedPath = rawPath.replace(/[\\/]+$/, "");

    if (
        normalizedHome.length > 0 &&
        (normalizedPath === normalizedHome ||
            normalizedPath.startsWith(`${normalizedHome}/`) ||
            normalizedPath.startsWith(`${normalizedHome}\\`))
    ) {
        const crumbs = [{ label: homeLabel, path: normalizedHome }];
        const relativeTail = normalizedPath.slice(normalizedHome.length).replace(/^[\\/]+/, "");
        let running = normalizedHome;
        for (const segment of relativeTail.split(/[\\/]/).filter(Boolean)) {
            running = `${running}${separator}${segment}`;
            crumbs.push({ label: segment, path: running });
        }
        return crumbs;
    }

    if (WINDOWS_DRIVE_PATTERN.test(rawPath)) {
        const driveRoot = `${rawPath.slice(0, 2)}${separator}`;
        const crumbs = [{ label: driveRoot, path: driveRoot }];
        let running = driveRoot;
        for (const segment of rawPath.slice(2).split(/[\\/]/).filter(Boolean)) {
            running = running.endsWith(separator)
                ? `${running}${segment}`
                : `${running}${separator}${segment}`;
            crumbs.push({ label: segment, path: running });
        }
        return crumbs;
    }

    const crumbs = [{ label: "/", path: "/" }];
    let running = "";
    for (const segment of rawPath.split("/").filter(Boolean)) {
        running = `${running}/${segment}`;
        crumbs.push({ label: segment, path: running });
    }
    return crumbs;
}

/**
 * Builds breadcrumbs for vault-relative paths rooted at `Vault`.
 * @param {string} rawPath Vault-relative path.
 * @param {string} homeLabel Root label (`"Vault"`).
 * @returns {Array<{ label: string, path: string }>}
 */
function buildVaultBreadcrumbs(rawPath, homeLabel) {
    const crumbs = [{ label: homeLabel, path: "" }];
    if (!rawPath) {
        return crumbs;
    }
    let running = "";
    for (const segment of rawPath.split("/").filter(Boolean)) {
        running = running ? `${running}/${segment}` : segment;
        crumbs.push({ label: segment, path: running });
    }
    return crumbs;
}

/**
 * Checks whether a vault-relative path contains disallowed characters or percent-encoded slashes.
 * @param {string} candidate Candidate path.
 * @returns {boolean}
 */
function hasUnsafeVaultPathCharacters(candidate) {
    const lowered = candidate.toLowerCase();
    if (lowered.includes("%2f") || lowered.includes("%5c")) {
        return true;
    }
    for (let index = 0; index < candidate.length; index += 1) {
        const code = candidate.charCodeAt(index);
        if (code === 0x5c || code === 0x3a || isForbiddenControlOrBidiCode(code)) {
            return true;
        }
    }
    return false;
}

/**
 * Returns true when `code` is C0/DEL/C1 control or Unicode BiDi override/isolate.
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
 * Normalizes a system path into forward-slash comparison form while preserving POSIX and drive roots.
 * @param {string} rawPath Raw absolute system path.
 * @returns {string}
 */
function normalizeSystemComparisonPath(rawPath) {
    const slashed = rawPath.replace(/\\/g, "/");
    if (/^\/+$/.test(slashed)) {
        return "/";
    }
    if (/^[A-Za-z]:\/+$/.test(slashed) || /^[A-Za-z]:$/.test(slashed)) {
        return `${slashed[0].toUpperCase()}:/`;
    }
    const trimmed = slashed.replace(/\/+$/, "");
    if (/^[A-Za-z]:\//.test(trimmed)) {
        return `${trimmed[0].toUpperCase()}${trimmed.slice(1)}`;
    }
    return trimmed;
}

/**
 * Resolves the immediate child directory inside a desktop system `ancestorPath`.
 * @param {string} descendantPath Trimmed descendant path.
 * @param {string} ancestorPath Trimmed ancestor path.
 * @param {string} separator Platform separator.
 * @returns {string | null}
 */
function resolveSystemImmediateChild(descendantPath, ancestorPath, separator) {
    if (descendantPath.length === 0 || ancestorPath.length === 0) {
        return null;
    }
    const effectiveSeparator =
        separator === "\\" || ancestorPath.includes("\\") || descendantPath.includes("\\") ? "\\" : "/";
    const normalizedDescendant = normalizeSystemComparisonPath(descendantPath);
    const normalizedAncestor = normalizeSystemComparisonPath(ancestorPath);

    if (normalizedAncestor === "/") {
        if (!normalizedDescendant.startsWith("/") || normalizedDescendant.length <= 1) {
            return null;
        }
        const firstSegment = normalizedDescendant.slice(1).split("/")[0];
        return firstSegment ? joinDirectoryPath("/", firstSegment, "system", "/") : null;
    }
    if (WINDOWS_DRIVE_ROOT_PATTERN.test(normalizedAncestor)) {
        if (
            !normalizedDescendant.startsWith(normalizedAncestor) ||
            normalizedDescendant.length <= normalizedAncestor.length
        ) {
            return null;
        }
        const firstSegment = normalizedDescendant.slice(normalizedAncestor.length).split("/")[0];
        const driveRoot = `${ancestorPath.slice(0, 2)}${effectiveSeparator}`;
        return firstSegment ? joinDirectoryPath(driveRoot, firstSegment, "system", effectiveSeparator) : null;
    }
    const prefix = `${normalizedAncestor}/`;
    if (!normalizedDescendant.startsWith(prefix)) {
        return null;
    }
    const firstSegment = normalizedDescendant.slice(prefix.length).split("/")[0];
    if (!firstSegment) {
        return null;
    }
    const cleanedAncestor = ancestorPath.replace(/[\\/]+$/, "");
    return joinDirectoryPath(cleanedAncestor, firstSegment, "system", effectiveSeparator);
}

/**
 * Resolves the immediate child directory inside a vault-relative `ancestorPath`.
 * @param {string} descendantPath Trimmed vault descendant path.
 * @param {string} ancestorPath Trimmed vault ancestor path.
 * @returns {string | null}
 */
function resolveVaultImmediateChild(descendantPath, ancestorPath) {
    const cleanedDescendant = descendantPath.replace(/^\/+|\/+$/g, "");
    const cleanedAncestor = ancestorPath.replace(/^\/+|\/+$/g, "");
    if (cleanedDescendant.length === 0) {
        return null;
    }
    if (cleanedAncestor.length === 0) {
        const firstSegment = cleanedDescendant.split("/")[0];
        return firstSegment || null;
    }
    const prefix = `${cleanedAncestor}/`;
    if (!cleanedDescendant.startsWith(prefix)) {
        return null;
    }
    const firstSegment = cleanedDescendant.slice(prefix.length).split("/")[0];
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
    return {
        extension: baseName.slice(dotIndex + 1),
        stem: baseName.slice(0, dotIndex),
    };
}
