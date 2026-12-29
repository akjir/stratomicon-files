// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure thumbnail and Tier B preview eligibility, target/URL validation, cache-bust token
 * normalization, deterministic cache key construction, and error formatting helpers for
 * `stratomicon-files`.
 */

import {
    isSafeSystemPath,
    isSafeVaultRelativePath,
    stripControlCharacters,
} from "./file_browser_path_security.js";
import { resolveLowercaseExtension } from "./file_browser_sort.js";

const LOOPBACK_HOSTS = Object.freeze(
    new Set(["127.0.0.1", "[::1]", "::1", "localhost", "stratomicon-plugin.localhost"])
);
const MAX_CACHE_BUST_TOKEN_CHARS = 128;
const MAX_THUMBNAIL_URL_CHARS = 12 * 1024 * 1024;
const NON_DIAGNOSTIC_ERROR_CODES = Object.freeze(new Set(["aborted", "plugin_unloaded"]));
const SAFE_DATA_IMAGE_PREFIXES = Object.freeze([
    "data:image/apng;base64,",
    "data:image/gif;base64,",
    "data:image/jpeg;base64,",
    "data:image/png;base64,",
    "data:image/webp;base64,",
]);
const THUMBNAIL_CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const THUMBNAIL_ELIGIBLE_EXTENSIONS = Object.freeze(
    new Set([
        "3gp", "3mf", "aac", "ai", "arw", "avi", "avif", "blend", "bmp", "cbr", "cbz", "cr2",
        "cr3", "dds", "djvu", "dng", "docx", "eps", "epub", "exr", "flac", "flv", "gif", "glb",
        "gltf", "hdr", "heic", "heif", "ico", "jfif", "jpeg", "jpg", "jxl", "kra", "m2ts", "m4a",
        "m4v", "mkv", "mov", "mp3", "mp4", "mpeg", "mpg", "nef", "obj", "odp", "ods", "odt", "ogg",
        "ogv", "opus", "ora", "orf", "otf", "pbm", "pdf", "pgm", "png", "ppm", "pptx", "ps", "psd",
        "qoi", "raw", "rtf", "rw2", "stl", "svg", "tga", "tif", "tiff", "ttf", "wav", "webm", "webp",
        "wma", "wmv", "woff", "woff2", "xcf", "xlsx",
    ])
);
const THUMBNAIL_ELIGIBLE_MIMES = Object.freeze(
    new Set([
        "application/epub+zip",
        "application/pdf",
        "application/postscript",
        "application/rtf",
        "application/vnd.oasis.opendocument.presentation",
        "application/vnd.oasis.opendocument.spreadsheet",
        "application/vnd.oasis.opendocument.text",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/x-blender",
        "application/x-krita",
    ])
);
const THUMBNAIL_ELIGIBLE_MIME_PREFIXES = Object.freeze([
    "audio/",
    "font/",
    "image/",
    "model/",
    "video/",
]);
const THUMBNAIL_ERROR_LABELS = Object.freeze({
    file_not_found: "File not found",
    host_permission_approval_required: "System permission required",
    invalid_thumbnail_bucket: "Invalid thumbnail size",
    path_excluded: "Excluded path",
    permission_denied: "Permission denied",
    rate_limit_exceeded: "Thumbnail request rate limited",
    rpc_timeout: "Thumbnail request timed out",
    system_fs_invalid_path: "Invalid system path",
    system_fs_not_found: "File not found",
    system_fs_unavailable: "System thumbnails unavailable",
    thumbnail_invalid_output: "Invalid thumbnail output",
    thumbnail_os_backend_failed: "OS thumbnailer failed",
    thumbnail_os_backend_unavailable: "OS thumbnailer unavailable",
    thumbnail_provider_failed: "Thumbnail provider failed",
    thumbnail_timeout: "Thumbnail timed out",
    thumbnail_too_large: "File exceeds thumbnail size limit",
    too_many_requests: "Too many thumbnail requests",
});
const THUMBNAIL_RETRYABLE_ERROR_CODES = Object.freeze(
    new Set([
        "rate_limit_exceeded",
        "rpc_timeout",
        "thumbnail_invalid_output",
        "thumbnail_load_failed",
        "thumbnail_os_backend_failed",
        "thumbnail_os_backend_unavailable",
        "thumbnail_provider_failed",
        "thumbnail_timeout",
        "too_many_requests",
    ])
);
const VALID_THUMBNAIL_BUCKETS = Object.freeze(new Set(["lg", "md", "sm", "xl"]));

/**
 * Builds the deterministic LRU cache key for one Tier B `context.previews.inspect` entry.
 * @param {ThumbnailTarget} target Validated thumbnail target.
 * @param {ExplorerEntry} entry Explorer entry metadata.
 * @returns {string}
 */
export function buildPreviewCacheKey(target, entry) {
    const sizePart = Number.isFinite(entry?.sizeBytes) ? String(entry.sizeBytes) : "0";
    const modifiedPart = Number.isFinite(entry?.modifiedAtMs) ? String(entry.modifiedAtMs) : "none";
    const kindPart = entry?.isDir ? "dir" : "file";
    return `${buildTargetKey(target)}|${sizePart}|${modifiedPart}|${kindPart}`;
}

/**
 * Builds the canonical string discriminator for a validated `ThumbnailTarget`.
 * @param {ThumbnailTarget} target Validated vault or system target.
 * @returns {string}
 */
export function buildTargetKey(target) {
    return target.kind === "vault" ? `vault:${target.relativePath}` : `system:${target.path}`;
}

/**
 * Builds the deterministic LRU cache key for one thumbnail request.
 * @param {string} targetKey Canonical target discriminator.
 * @param {ExplorerEntry | null} entry Optional entry metadata providing mtime and size versioning.
 * @param {ThumbnailSizeBucket} size Discrete size bucket.
 * @param {boolean} preserveAnimation Whether animated raster passthrough was requested.
 * @param {unknown} cacheBustToken Optional explicit cache-bust token.
 * @returns {string}
 */
export function buildThumbnailCacheKey(targetKey, entry, size, preserveAnimation, cacheBustToken) {
    const sizePart = entry && Number.isFinite(entry.sizeBytes) ? String(entry.sizeBytes) : "na";
    const modifiedPart = entry && Number.isFinite(entry.modifiedAtMs) ? String(entry.modifiedAtMs) : "na";
    const animPart = preserveAnimation ? "anim" : "static";
    const normalizedBust = normalizeCacheBustToken(cacheBustToken);
    const bustPart = normalizedBust !== null ? `|bust:${String(normalizedBust)}` : "";
    return `${targetKey}|${sizePart}|${modifiedPart}|${size}|${animPart}${bustPart}`;
}

/**
 * Validates and clamps a positive integer configuration bound.
 * @param {unknown} value Candidate bound.
 * @param {number} fallback Default value.
 * @returns {number}
 */
export function clampPositiveInteger(value, fallback) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Builds a normalized, ref-counted ready thumbnail cache record from a validated host response.
 * @param {Extract<ThumbnailClientResult, { status: "ready" }>} rawResult Validated ready host payload.
 * @param {boolean} pendingRelease Whether the record must revoke immediately on last release.
 * @returns {CachedReadyThumbnailRecord}
 */
export function createCachedReadyRecord(rawResult, pendingRelease) {
    return {
        animated: Boolean(rawResult.animated),
        cacheHit: Boolean(rawResult.cacheHit),
        contentType: String(rawResult.contentType ?? "image/png"),
        etag: String(rawResult.etag ?? ""),
        height: normalizePositiveDimension(rawResult.height),
        kind: "ready",
        pendingRelease,
        providerId: String(rawResult.providerId ?? ""),
        rawRelease: typeof rawResult.release === "function" ? rawResult.release : null,
        refCount: 0,
        sourceHeight: normalizeNullableDimension(rawResult.sourceHeight),
        sourceWidth: normalizeNullableDimension(rawResult.sourceWidth),
        url: rawResult.url,
        width: normalizePositiveDimension(rawResult.width),
    };
}

/**
 * Constructs an `Error` instance stamped with a typed Stratomicon `.code` property.
 * @param {string} code Canonical machine error code.
 * @param {string} message Human-readable error message.
 * @returns {Error & { code: string }}
 */
export function createThumbnailCodedError(code, message) {
    const error = /** @type {Error & { code: string }} */ (new Error(message));
    error.code = code;
    return error;
}

/**
 * Resolves the warning logger for thumbnail diagnostic failures.
 * @param {ShellPluginContext | null} context Host plugin context.
 * @param {((eventName: string, error: unknown) => void) | undefined} customLogger Optional override.
 * @returns {(eventName: string, error: unknown) => void}
 */
export function createThumbnailWarningLogger(context, customLogger) {
    if (typeof customLogger === "function") {
        return customLogger;
    }
    return (eventName, error) => {
        if (typeof context?.log?.warn === "function") {
            void context.log
                .warn(eventName, {
                    code: extractErrorCode(error),
                    reason: formatThumbnailErrorSummary(
                        extractErrorCode(error),
                        extractErrorMessage(error)
                    ),
                })
                .catch(() => {});
        }
    };
}

/**
 * Builds a frozen `unsupported` thumbnail client result.
 * @param {boolean} [animated] Whether the source format is animated.
 * @param {unknown} [mimeType] Optional MIME type string.
 * @returns {Extract<ThumbnailClientResult, { status: "unsupported" }>}
 */
export function createUnsupportedThumbnailResult(animated = false, mimeType = "application/octet-stream") {
    return Object.freeze({
        animated: Boolean(animated),
        mimeType: String(mimeType ?? "application/octet-stream"),
        status: "unsupported",
    });
}

/**
 * Extracts a canonical machine error code from an unknown thrown value.
 * @param {unknown} error Caught error value.
 * @returns {string}
 */
export function extractErrorCode(error) {
    if (error && typeof error === "object") {
        const record = /** @type {{ code?: unknown, name?: unknown }} */ (error);
        if (typeof record.code === "string" && record.code.trim().length > 0) {
            return record.code.trim();
        }
        if (record.name === "AbortError") {
            return "aborted";
        }
    }
    return "thumbnail_load_failed";
}

/**
 * Extracts a sanitized message string from an unknown thrown value.
 * @param {unknown} error Caught error value.
 * @returns {string}
 */
export function extractErrorMessage(error) {
    if (
        error &&
        typeof error === "object" &&
        typeof (/** @type {{ message?: unknown }} */ (error).message) === "string"
    ) {
        return /** @type {{ message: string }} */ (error).message;
    }
    return typeof error === "string" ? error : "";
}

/**
 * Formats a concise Sentence-case diagnostic label for a Stratomicon thumbnail error code.
 * @param {unknown} code Machine error code.
 * @param {unknown} [fallbackMessage] Optional fallback error message.
 * @returns {string}
 */
export function formatThumbnailErrorSummary(code, fallbackMessage = "") {
    if (typeof code === "string" && Object.hasOwn(THUMBNAIL_ERROR_LABELS, code)) {
        return THUMBNAIL_ERROR_LABELS[/** @type {keyof typeof THUMBNAIL_ERROR_LABELS} */ (code)];
    }
    const cleaned =
        typeof fallbackMessage === "string" ? stripControlCharacters(fallbackMessage, 140).trim() : "";
    return cleaned.length > 0 ? cleaned : "Thumbnail unavailable";
}

/**
 * Returns true when `code` represents a normal lifecycle teardown error that must not be logged
 * as an operational warning or stored in the error cache.
 * @param {unknown} code Machine error code.
 * @returns {boolean}
 */
export function isNonDiagnosticThumbnailError(code) {
    return typeof code === "string" && NON_DIAGNOSTIC_ERROR_CODES.has(code);
}

/**
 * Returns true when `entry` is eligible for Tier B `context.previews.inspect` metadata/excerpt inspection.
 * Excludes symlinks, trashed items, and invalid paths so Stratomicon never receives rejected targets.
 * @param {ExplorerEntry | null | undefined} entry Candidate entry.
 * @param {"system" | "vault"} mode Active explorer backend mode.
 * @returns {boolean}
 */
export function isPreviewInspectableEntry(entry, mode) {
    if (!entry || typeof entry !== "object" || entry.isSymlink === true) {
        return false;
    }
    if (entry.trashId !== null && entry.trashId !== undefined) {
        return false;
    }
    return resolveThumbnailTarget(entry, mode) !== null;
}

/**
 * Returns true when a thumbnail failure code represents a transient or operational error eligible
 * for manual user retry in the Details Inspector or Quick Preview modal.
 * @param {unknown} code Machine error code.
 * @returns {boolean}
 */
export function isRetryableThumbnailError(code) {
    return typeof code === "string" && THUMBNAIL_RETRYABLE_ERROR_CODES.has(code);
}

/**
 * Validates that a thumbnail image URL uses a safe non-executable local scheme and raster image type.
 * Explicitly rejects remote `http:`/`https:` hosts, `data:image/svg+xml`, `javascript:`, `file:`,
 * embedded credentials, and control characters.
 * @param {unknown} rawUrl Candidate thumbnail image URL.
 * @returns {boolean}
 */
export function isSafeThumbnailUrl(rawUrl) {
    if (
        typeof rawUrl !== "string" ||
        rawUrl.length === 0 ||
        rawUrl.length > MAX_THUMBNAIL_URL_CHARS ||
        rawUrl.trim() !== rawUrl ||
        THUMBNAIL_CONTROL_CHAR_PATTERN.test(rawUrl)
    ) {
        return false;
    }
    if (rawUrl.startsWith("blob:")) {
        return rawUrl.length > 5;
    }
    if (rawUrl.startsWith("data:")) {
        const lowerPrefix = rawUrl.slice(0, 32).toLowerCase();
        return SAFE_DATA_IMAGE_PREFIXES.some((prefix) => lowerPrefix.startsWith(prefix));
    }
    try {
        const parsed = new URL(rawUrl);
        if (parsed.username.length > 0 || parsed.password.length > 0) {
            return false;
        }
        if (parsed.protocol === "stratomicon-plugin:") {
            return true;
        }
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Returns true when `entry` is a regular, non-empty, non-symlink, non-trashed file eligible for
 * visual thumbnail generation via Stratomicon's central OS-docked / WASM thumbnail pipeline.
 * @param {ExplorerEntry | null | undefined} entry Candidate explorer entry.
 * @returns {boolean}
 */
export function isThumbnailEligibleEntry(entry) {
    if (!entry || typeof entry !== "object") {
        return false;
    }
    if (entry.isDir === true || entry.isSymlink === true || entry.isNom === true) {
        return false;
    }
    if (entry.trashId !== null && entry.trashId !== undefined) {
        return false;
    }
    if (typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes <= 0) {
        return false;
    }
    const extension = resolveLowercaseExtension(entry);
    if (extension === "nom") {
        return false;
    }
    if (extension.length > 0 && THUMBNAIL_ELIGIBLE_EXTENSIONS.has(extension)) {
        return true;
    }
    const bareMime = normalizeBareMimeType(entry.mimeType);
    if (bareMime.length === 0) {
        return false;
    }
    if (THUMBNAIL_ELIGIBLE_MIMES.has(bareMime)) {
        return true;
    }
    return THUMBNAIL_ELIGIBLE_MIME_PREFIXES.some((prefix) => bareMime.startsWith(prefix));
}

/**
 * Extracts a bare lowercase MIME essence (stripping `;charset=...` parameters).
 * @param {unknown} rawMime Candidate MIME string.
 * @returns {string}
 */
export function normalizeBareMimeType(rawMime) {
    if (typeof rawMime !== "string") {
        return "";
    }
    const bare = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
    return bare.includes("/") ? bare : "";
}

/**
 * Normalizes an optional thumbnail cache-bust token into a trimmed non-empty string (`<= 128`
 * characters), a finite number, or `null`.
 * @param {unknown} rawToken Candidate cache-bust token.
 * @returns {string | number | null}
 */
export function normalizeCacheBustToken(rawToken) {
    if (typeof rawToken === "number") {
        return Number.isFinite(rawToken) ? rawToken : null;
    }
    if (typeof rawToken === "string") {
        const trimmed = rawToken.trim();
        if (trimmed.length === 0) {
            return null;
        }
        return trimmed.length > MAX_CACHE_BUST_TOKEN_CHARS
            ? trimmed.slice(0, MAX_CACHE_BUST_TOKEN_CHARS)
            : trimmed;
    }
    return null;
}

/**
 * Normalizes an optional positive pixel dimension into a safe integer or `null`.
 * @param {unknown} value Candidate dimension.
 * @returns {number | null}
 */
export function normalizeNullableDimension(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Normalizes a non-negative integer pixel dimension, defaulting to `0`.
 * @param {unknown} value Candidate dimension.
 * @returns {number}
 */
export function normalizePositiveDimension(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Normalizes a discrete thumbnail size bucket token, defaulting to `"md"`.
 * @param {unknown} rawSize Candidate size bucket.
 * @returns {ThumbnailSizeBucket}
 */
export function normalizeSizeBucket(rawSize) {
    if (typeof rawSize === "string" && VALID_THUMBNAIL_BUCKETS.has(rawSize)) {
        return /** @type {ThumbnailSizeBucket} */ (rawSize);
    }
    return "md";
}

/**
 * Wraps an unknown thrown value into an `Error` preserving its canonical `.code`.
 * @param {unknown} rawError Caught error value.
 * @returns {Error & { code: string }}
 */
export function normalizeThumbnailError(rawError) {
    const code = extractErrorCode(rawError);
    const message = formatThumbnailErrorSummary(code, extractErrorMessage(rawError));
    if (rawError instanceof Error && (/** @type {{ code?: unknown }} */ (rawError)).code === code) {
        return /** @type {Error & { code: string }} */ (rawError);
    }
    return createThumbnailCodedError(code, message);
}

/**
 * Resolves a validated Stratomicon `ThumbnailTarget` for `entry` in `mode`, returning `null` if unsafe.
 * @param {{ path?: unknown } | null | undefined} entry Candidate entry.
 * @param {"system" | "vault"} mode Active backend mode.
 * @returns {ThumbnailTarget | null}
 */
export function resolveThumbnailTarget(entry, mode) {
    const rawPath = typeof entry?.path === "string" ? entry.path : "";
    if (rawPath.length === 0) {
        return null;
    }
    if (mode === "system") {
        return isSafeSystemPath(rawPath) ? { kind: "system", path: rawPath } : null;
    }
    if (mode === "vault") {
        return isSafeVaultRelativePath(rawPath) ? { kind: "vault", relativePath: rawPath } : null;
    }
    return null;
}

/**
 * Resolves and validates the target descriptor from a `ThumbnailRequestParams` object.
 * @param {ThumbnailRequestParams | null | undefined} request Request parameters.
 * @returns {ThumbnailTarget | null}
 */
export function resolveValidatedTargetFromRequest(request) {
    if (request?.target && typeof request.target === "object") {
        if (request.target.kind === "vault") {
            return isSafeVaultRelativePath(request.target.relativePath)
                ? { kind: "vault", relativePath: request.target.relativePath }
                : null;
        }
        if (request.target.kind === "system") {
            return isSafeSystemPath(request.target.path)
                ? { kind: "system", path: request.target.path }
                : null;
        }
        return null;
    }
    if (request?.entry && (request.mode === "system" || request.mode === "vault")) {
        return resolveThumbnailTarget(request.entry, request.mode);
    }
    return null;
}

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */

/**
 * @typedef {{
 *   animated: boolean,
 *   cacheHit: boolean,
 *   contentType: string,
 *   etag: string,
 *   height: number,
 *   kind: "ready",
 *   pendingRelease: boolean,
 *   providerId: string,
 *   rawRelease: (() => void) | null,
 *   refCount: number,
 *   sourceHeight: number | null,
 *   sourceWidth: number | null,
 *   url: string,
 *   width: number,
 * }} CachedReadyThumbnailRecord
 */

/**
 * @typedef {{
 *   bypassErrorCache?: boolean,
 *   cacheBustToken?: string | number | null,
 *   entry?: ExplorerEntry | null,
 *   mode?: "system" | "vault",
 *   preserveAnimation?: boolean,
 *   priority?: "high" | "normal",
 *   signal?: AbortSignal | null,
 *   size?: ThumbnailSizeBucket,
 *   target?: ThumbnailTarget | null,
 * }} ThumbnailRequestParams
 */
