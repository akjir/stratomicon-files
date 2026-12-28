// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Central Stratomicon thumbnail (`context.thumbnails`) and Tier B preview (`context.previews`)
 * coordinator for `stratomicon-files`.
 *
 * Enforces bounded concurrency (`plugin-bridge/1` safe), priority queuing (Inspector/Quick Preview
 * ahead of Grid/List), singleflight deduplication, ref-counted LRU `blob:` URL caching and
 * revocation, strict ADR-0004 error propagation (zero `<canvas>` or raw-byte fallback), and
 * memory-trim restoration.
 */

import {
    isSafeSystemPath,
    isSafeVaultRelativePath,
    stripControlCharacters,
} from "./file_browser_paths.js";
import { resolveLowercaseExtension } from "./file_browser_sort.js";
import {
    createManagedInspectorThumbnailBinding,
    createManagedPaneThumbnailScope,
} from "./file_browser_thumbnail_bindings.js";

const DEFAULT_MAX_CACHE_ENTRIES = 96;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 4;
const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 64;
const LOOPBACK_HOSTS = Object.freeze(new Set(["127.0.0.1", "[::1]", "::1", "localhost"]));
const MAX_LOGGED_ERROR_KEYS = 128;
const MAX_PREVIEW_EXCERPT_LINES = 16;
const MAX_PREVIEW_LINE_CHARS = 200;
const MAX_PREVIEW_METADATA_CHIPS = 12;
const MAX_PREVIEW_SAMPLE_ITEMS = 20;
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
const VALID_PREVIEW_KINDS = Object.freeze(
    new Set(["archive", "audio", "binary", "document", "folder", "image", "pdf", "text", "video"])
);
const VALID_THUMBNAIL_BUCKETS = Object.freeze(new Set(["lg", "md", "sm", "xl"]));

/**
 * Creates the per-window central thumbnail and Tier B file preview coordinator wrapping
 * Stratomicon's `context.thumbnails` and `context.previews` APIs.
 * @param {ExplorerThumbnailServiceOptions} options Service dependencies and bounds.
 * @returns {ExplorerThumbnailService}
 */
export function createExplorerThumbnailService(options) {
    const context = options?.context ?? null;
    const thumbnailsApi =
        typeof context?.thumbnails?.request === "function" ? context.thumbnails : null;
    const previewsApi =
        typeof context?.previews?.inspect === "function" ? context.previews : null;
    const lifecycleSignal = options?.lifecycleSignal ?? null;
    const defaultGlobalObject = options?.globalObject ?? context?.globalObject ?? globalThis;
    const bindingHelpers = Object.freeze({
        extractErrorCode,
        extractErrorMessage,
        formatThumbnailErrorSummary,
        isRetryableThumbnailError,
        normalizeSizeBucket,
    });

    /** @type {ThumbnailServiceRuntime} */
    const runtime = {
        activeCount: 0,
        activeInspectorBindings: new Set(),
        activePaneScopes: new Set(),
        disposed: Boolean(lifecycleSignal?.aborted),
        highPriorityQueue: [],
        inflightPreviews: new Map(),
        inflightThumbnails: new Map(),
        lifecycleSignal,
        logWarning: createThumbnailWarningLogger(context, options?.logWarning),
        loggedErrorKeys: new Set(),
        maxCacheEntries: clampPositiveInteger(options?.maxCacheEntries, DEFAULT_MAX_CACHE_ENTRIES),
        maxConcurrent: clampPositiveInteger(options?.maxConcurrent, DEFAULT_MAX_CONCURRENT_REQUESTS),
        maxPreviewCacheEntries: clampPositiveInteger(
            options?.maxPreviewCacheEntries,
            DEFAULT_MAX_PREVIEW_CACHE_ENTRIES
        ),
        normalPriorityQueue: [],
        previewCache: new Map(),
        previewsApi,
        thumbnailCache: new Map(),
        thumbnailsApi,
    };

    const isDead = () => runtime.disposed || Boolean(runtime.lifecycleSignal?.aborted);
    const requestThumbnail = (request) => requestThumbnailFromRuntime(runtime, request);
    const inspectEntryPreview = (entry, mode, inspectOptions = {}) =>
        inspectEntryPreviewFromRuntime(runtime, entry, mode, inspectOptions);
    const clearErrorCache = () => clearRuntimeErrorCache(runtime);
    const clearCache = () => clearRuntimeCache(runtime);

    const trimMemory = () => {
        if (runtime.disposed) {
            return;
        }
        for (const scope of [...runtime.activePaneScopes]) {
            scope.trimMemory();
        }
        for (const binding of [...runtime.activeInspectorBindings]) {
            binding.trimMemory();
        }
        if (typeof runtime.thumbnailsApi?.trimMemory === "function") {
            try {
                runtime.thumbnailsApi.trimMemory();
            } catch {
                // Ignore host trimMemory errors during memory pressure cleanup.
            }
        }
        clearCache();
    };

    const restoreTrimmed = () => {
        if (isDead()) {
            return;
        }
        for (const scope of [...runtime.activePaneScopes]) {
            scope.restoreIfTrimmed();
        }
        for (const binding of [...runtime.activeInspectorBindings]) {
            binding.restoreIfTrimmed();
        }
    };

    const dispose = () => disposeThumbnailServiceRuntime(runtime);

    if (typeof lifecycleSignal?.addEventListener === "function") {
        lifecycleSignal.addEventListener("abort", dispose, { once: true });
    }

    return {
        bindInspectorStage: (bindOptions) =>
            createManagedInspectorThumbnailBinding({
                ...bindOptions,
                activeInspectorBindings: runtime.activeInspectorBindings,
                helpers: bindingHelpers,
                isServiceDead: isDead,
                requestThumbnail,
            }),
        clearCache,
        clearErrorCache,
        createPaneScope: (scopeOptions) =>
            createManagedPaneThumbnailScope({
                activePaneScopes: runtime.activePaneScopes,
                globalObject: scopeOptions?.globalObject ?? defaultGlobalObject,
                helpers: bindingHelpers,
                isServiceDead: isDead,
                requestThumbnail,
                scrollContainer: scopeOptions?.scrollContainer ?? null,
            }),
        dispose,
        hasPreviews: previewsApi !== null,
        hasThumbnails: thumbnailsApi !== null,
        inspectEntryPreview,
        requestThumbnail,
        restoreTrimmed,
        trimMemory,
    };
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
 * Acquires a ref-counted handle for a cached ready thumbnail record.
 * @param {CachedReadyThumbnailRecord} record Cached ready record.
 * @returns {Extract<ThumbnailClientResult, { status: "ready" }>}
 */
function acquireReadyResult(record) {
    record.refCount += 1;
    let released = false;
    return Object.freeze({
        animated: record.animated,
        cacheHit: record.cacheHit,
        contentType: record.contentType,
        etag: record.etag,
        height: record.height,
        providerId: record.providerId,
        release() {
            if (released) {
                return;
            }
            released = true;
            record.refCount = Math.max(0, record.refCount - 1);
            if (record.refCount === 0 && record.pendingRelease) {
                record.pendingRelease = false;
                invokeReleaseSafe(record.rawRelease);
            }
        },
        sourceHeight: record.sourceHeight,
        sourceWidth: record.sourceWidth,
        status: "ready",
        url: record.url,
        width: record.width,
    });
}

/**
 * Builds the deterministic LRU cache key for one Tier B `context.previews.inspect` entry.
 * @param {ThumbnailTarget} target Validated thumbnail target.
 * @param {ExplorerEntry} entry Explorer entry metadata.
 * @returns {string}
 */
function buildPreviewCacheKey(target, entry) {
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
function buildTargetKey(target) {
    return target.kind === "vault" ? `vault:${target.relativePath}` : `system:${target.path}`;
}

/**
 * Builds the deterministic LRU cache key for one thumbnail request.
 * @param {string} targetKey Canonical target discriminator.
 * @param {ExplorerEntry | null} entry Optional entry metadata providing mtime and size versioning.
 * @param {ThumbnailSizeBucket} size Discrete size bucket.
 * @param {boolean} preserveAnimation Whether animated raster passthrough was requested.
 * @param {string | number | null} cacheBustToken Optional explicit cache-bust token.
 * @returns {string}
 */
function buildThumbnailCacheKey(targetKey, entry, size, preserveAnimation, cacheBustToken) {
    const sizePart = entry && Number.isFinite(entry.sizeBytes) ? String(entry.sizeBytes) : "na";
    const modifiedPart = entry && Number.isFinite(entry.modifiedAtMs) ? String(entry.modifiedAtMs) : "na";
    const animPart = preserveAnimation ? "anim" : "static";
    const bustPart =
        cacheBustToken !== null && cacheBustToken !== undefined && cacheBustToken !== ""
            ? `|bust:${String(cacheBustToken)}`
            : "";
    return `${targetKey}|${sizePart}|${modifiedPart}|${size}|${animPart}${bustPart}`;
}

/**
 * Cancels one singleflight waiter, aborting the underlying host call only when the last waiter leaves.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Active singleflight job.
 * @param {ThumbnailWaiter} waiter Waiter to cancel.
 */
function cancelWaiter(runtime, job, waiter) {
    if (!job.waiters.delete(waiter)) {
        return;
    }
    waiter.cleanup();
    waiter.reject(createCodedError("aborted", "Thumbnail request was aborted."));
    if (job.waiters.size > 0) {
        return;
    }
    job.cancelled = true;
    runtime.inflightThumbnails.delete(job.cacheKey);
    if (job.queued) {
        removeJobFromQueue(runtime.highPriorityQueue, job);
        removeJobFromQueue(runtime.normalPriorityQueue, job);
        job.queued = false;
    }
    if (job.hostController !== null) {
        try {
            job.hostController.abort();
        } catch {
            // Ignore host AbortController teardown errors.
        }
    }
}

/**
 * Validates and clamps a positive integer configuration bound.
 * @param {unknown} value Candidate bound.
 * @param {number} fallback Default value.
 * @returns {number}
 */
function clampPositiveInteger(value, fallback) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Clears all cached thumbnail and preview entries, releasing unreferenced `blob:` URLs immediately
 * and marking still-referenced entries for deferred release.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function clearRuntimeCache(runtime) {
    runtime.loggedErrorKeys.clear();
    runtime.previewCache.clear();
    runtime.inflightPreviews.clear();
    for (const [key, record] of runtime.thumbnailCache) {
        runtime.thumbnailCache.delete(key);
        if (record.kind === "ready") {
            if (record.refCount > 0) {
                record.pendingRelease = true;
            } else {
                invokeReleaseSafe(record.rawRelease);
            }
        }
    }
}

/**
 * Evicts cached operational error records so explicit refreshes (`Ctrl+R`) retry failed files.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function clearRuntimeErrorCache(runtime) {
    runtime.loggedErrorKeys.clear();
    for (const [key, record] of runtime.thumbnailCache) {
        if (record.kind === "error") {
            runtime.thumbnailCache.delete(key);
        }
    }
}

/**
 * Constructs an `Error` instance stamped with a typed Stratomicon `.code` property.
 * @param {string} code Canonical machine error code.
 * @param {string} message Human-readable error message.
 * @returns {Error & { code: string }}
 */
function createCodedError(code, message) {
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
function createThumbnailWarningLogger(context, customLogger) {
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
 * Disposes all in-flight jobs, pane scopes, inspector bindings, and cached object URLs idempotently.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function disposeThumbnailServiceRuntime(runtime) {
    if (runtime.disposed) {
        return;
    }
    runtime.disposed = true;
    for (const job of runtime.inflightThumbnails.values()) {
        job.cancelled = true;
        job.queued = false;
        if (job.hostController !== null) {
            try {
                job.hostController.abort();
            } catch {
                // Ignore abort failures during shutdown.
            }
        }
        for (const waiter of job.waiters) {
            waiter.cleanup();
            waiter.reject(createCodedError("aborted", "Thumbnail service disposed."));
        }
        job.waiters.clear();
    }
    runtime.inflightThumbnails.clear();
    runtime.highPriorityQueue.length = 0;
    runtime.normalPriorityQueue.length = 0;
    for (const scope of [...runtime.activePaneScopes]) {
        scope.dispose();
    }
    runtime.activePaneScopes.clear();
    for (const binding of [...runtime.activeInspectorBindings]) {
        binding.dispose();
    }
    runtime.activeInspectorBindings.clear();
    clearRuntimeCache(runtime);
}

/**
 * Evicts unreferenced oldest entries when `runtime.thumbnailCache` exceeds `maxCacheEntries`,
 * preserving `protectedKey` so a freshly settled entry is never revoked before delivery.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {string} protectedKey Cache key just inserted.
 */
function evictCacheOverflow(runtime, protectedKey) {
    if (runtime.thumbnailCache.size <= runtime.maxCacheEntries) {
        return;
    }
    for (const [key, record] of runtime.thumbnailCache) {
        if (runtime.thumbnailCache.size <= runtime.maxCacheEntries) {
            break;
        }
        if (key === protectedKey || (record.kind === "ready" && record.refCount > 0)) {
            continue;
        }
        runtime.thumbnailCache.delete(key);
        if (record.kind === "ready") {
            invokeReleaseSafe(record.rawRelease);
        }
    }
}

/**
 * Extracts a canonical machine error code from an unknown thrown value.
 * @param {unknown} error Caught error value.
 * @returns {string}
 */
function extractErrorCode(error) {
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
function extractErrorMessage(error) {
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
 * Fetches and caches a sanitized Tier B `FilePreview` for `entry` with singleflight dedup.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ExplorerEntry} entry Candidate explorer entry.
 * @param {"system" | "vault"} mode Active backend mode.
 * @param {{ force?: boolean, signal?: AbortSignal | null }} inspectOptions Options.
 * @returns {Promise<FilePreview | null>}
 */
async function inspectEntryPreviewFromRuntime(runtime, entry, mode, inspectOptions) {
    if (
        isRuntimeDead(runtime) ||
        !runtime.previewsApi ||
        inspectOptions?.signal?.aborted ||
        !isPreviewInspectableEntry(entry, mode)
    ) {
        return null;
    }
    const target = resolveThumbnailTarget(entry, mode);
    if (target === null) {
        return null;
    }
    const cacheKey = buildPreviewCacheKey(target, entry);
    if (!inspectOptions?.force && runtime.previewCache.has(cacheKey)) {
        const cached = runtime.previewCache.get(cacheKey);
        if (cached) {
            runtime.previewCache.delete(cacheKey);
            runtime.previewCache.set(cacheKey, cached);
            return cached;
        }
    }
    let pending = runtime.inflightPreviews.get(cacheKey);
    if (!pending) {
        const previewsApi = runtime.previewsApi;
        pending = Promise.resolve()
            .then(() => previewsApi.inspect({ target }))
            .then((raw) => {
                runtime.inflightPreviews.delete(cacheKey);
                if (isRuntimeDead(runtime)) {
                    return null;
                }
                const normalized = normalizeFilePreview(raw);
                if (normalized !== null) {
                    runtime.previewCache.delete(cacheKey);
                    runtime.previewCache.set(cacheKey, normalized);
                    trimMapToCap(runtime.previewCache, runtime.maxPreviewCacheEntries);
                }
                return normalized;
            })
            .catch(() => {
                runtime.inflightPreviews.delete(cacheKey);
                return null;
            });
        runtime.inflightPreviews.set(cacheKey, pending);
    }
    const result = await pending;
    if (isRuntimeDead(runtime) || inspectOptions?.signal?.aborted) {
        return null;
    }
    return result;
}

/**
 * Invokes a thumbnail `release()` callback defensively so teardown never throws.
 * @param {(() => void) | null | undefined} releaseCallback Host or blob release callback.
 */
function invokeReleaseSafe(releaseCallback) {
    if (typeof releaseCallback !== "function") {
        return;
    }
    try {
        releaseCallback();
    } catch {
        // Ignore already-revoked object URL cleanup errors.
    }
}

/**
 * Returns true when the service has been disposed or its lifecycle signal has aborted.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @returns {boolean}
 */
function isRuntimeDead(runtime) {
    return runtime.disposed || Boolean(runtime.lifecycleSignal?.aborted);
}

/**
 * Extracts a bare lowercase MIME essence (stripping `;charset=...` parameters).
 * @param {unknown} rawMime Candidate MIME string.
 * @returns {string}
 */
function normalizeBareMimeType(rawMime) {
    if (typeof rawMime !== "string") {
        return "";
    }
    const bare = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
    return bare.includes("/") ? bare : "";
}

/**
 * Sanitizes and bounds a raw `FilePreview` DTO returned by `context.previews.inspect`.
 * @param {unknown} raw Raw host preview payload.
 * @returns {FilePreview | null}
 */
function normalizeFilePreview(raw) {
    if (!raw || typeof raw !== "object") {
        return null;
    }
    const record = /** @type {Record<string, any>} */ (raw);
    const kind =
        typeof record.kind === "string" && VALID_PREVIEW_KINDS.has(record.kind)
            ? /** @type {FilePreviewKind} */ (record.kind)
            : "binary";
    const coverCandidate =
        typeof record.coverRelativePath === "string" ? record.coverRelativePath.trim() : "";
    const coverRelativePath =
        coverCandidate.length > 0 && isSafeVaultRelativePath(coverCandidate) ? coverCandidate : null;

    /** @type {Array<string>} */
    const excerptLines = [];
    if (Array.isArray(record.excerptLines)) {
        const lineLimit =
            kind === "archive" || kind === "folder" ? MAX_PREVIEW_SAMPLE_ITEMS : MAX_PREVIEW_EXCERPT_LINES;
        const cap = Math.min(record.excerptLines.length, lineLimit);
        for (let index = 0; index < cap; index += 1) {
            if (typeof record.excerptLines[index] === "string") {
                excerptLines.push(
                    stripControlCharacters(record.excerptLines[index], MAX_PREVIEW_LINE_CHARS)
                );
            }
        }
    }

    /** @type {Array<PreviewMetadataItem>} */
    const metadata = [];
    if (Array.isArray(record.metadata)) {
        const cap = Math.min(record.metadata.length, MAX_PREVIEW_METADATA_CHIPS);
        for (let index = 0; index < cap; index += 1) {
            const item = record.metadata[index];
            if (!item || typeof item !== "object") {
                continue;
            }
            const label = stripControlCharacters(String(item.label ?? ""), 48).trim();
            const value = stripControlCharacters(String(item.value ?? ""), 96).trim();
            if (label.length === 0 || value.length === 0) {
                continue;
            }
            metadata.push({
                key: stripControlCharacters(String(item.key ?? label), 32).trim().toLowerCase(),
                label,
                value,
            });
        }
    }

    return Object.freeze({
        animated: Boolean(record.animated),
        coverRelativePath,
        excerptLines,
        fileName: stripControlCharacters(String(record.fileName ?? ""), 256).trim(),
        height: normalizeNullableDimension(record.height),
        kind,
        metadata,
        mimeType: normalizeBareMimeType(record.mimeType) || "application/octet-stream",
        sizeBytes:
            typeof record.sizeBytes === "number" && Number.isFinite(record.sizeBytes) && record.sizeBytes >= 0
                ? record.sizeBytes
                : 0,
        thumbnailSupported: Boolean(record.thumbnailSupported),
        title: stripControlCharacters(String(record.title ?? ""), 128).trim(),
        width: normalizeNullableDimension(record.width),
    });
}

/**
 * Normalizes an optional positive pixel dimension into a safe integer or `null`.
 * @param {unknown} value Candidate dimension.
 * @returns {number | null}
 */
function normalizeNullableDimension(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Normalizes a non-negative integer pixel dimension, defaulting to `0`.
 * @param {unknown} value Candidate dimension.
 * @returns {number}
 */
function normalizePositiveDimension(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Normalizes a discrete thumbnail size bucket token, defaulting to `"md"`.
 * @param {unknown} rawSize Candidate size bucket.
 * @returns {ThumbnailSizeBucket}
 */
function normalizeSizeBucket(rawSize) {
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
function normalizeThumbnailError(rawError) {
    const code = extractErrorCode(rawError);
    const message = formatThumbnailErrorSummary(code, extractErrorMessage(rawError));
    if (rawError instanceof Error && (/** @type {{ code?: unknown }} */ (rawError)).code === code) {
        return /** @type {Error & { code: string }} */ (rawError);
    }
    return createCodedError(code, message);
}

/**
 * Drains queued high- and normal-priority thumbnail jobs up to `runtime.maxConcurrent`.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function pumpQueue(runtime) {
    while (!isRuntimeDead(runtime) && runtime.activeCount < runtime.maxConcurrent) {
        const nextJob =
            runtime.highPriorityQueue.length > 0
                ? runtime.highPriorityQueue.shift()
                : runtime.normalPriorityQueue.length > 0
                  ? runtime.normalPriorityQueue.shift()
                  : null;
        if (!nextJob) {
            return;
        }
        if (nextJob.cancelled || nextJob.waiters.size === 0) {
            runtime.inflightThumbnails.delete(nextJob.cacheKey);
            continue;
        }
        nextJob.queued = false;
        runSingleflightJob(runtime, nextJob);
    }
}

/**
 * Emits a deduplicated structured warning log for an operational thumbnail error.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {string} targetKey Canonical target key.
 * @param {unknown} error Caught error.
 */
function recordDiagnosticError(runtime, targetKey, error) {
    const code = extractErrorCode(error);
    if (NON_DIAGNOSTIC_ERROR_CODES.has(code)) {
        return;
    }
    const dedupKey = `${code}|${targetKey}`;
    if (runtime.loggedErrorKeys.has(dedupKey)) {
        return;
    }
    if (runtime.loggedErrorKeys.size >= MAX_LOGGED_ERROR_KEYS) {
        const oldestKey = runtime.loggedErrorKeys.keys().next().value;
        if (typeof oldestKey === "string") {
            runtime.loggedErrorKeys.delete(oldestKey);
        }
    }
    runtime.loggedErrorKeys.add(dedupKey);
    runtime.logWarning("files.thumbnail_failed", error);
}

/**
 * Removes `job` from `queue` in place if present.
 * @param {Array<ThumbnailSingleflightJob>} queue Target priority queue.
 * @param {ThumbnailSingleflightJob} job Queued job to remove.
 */
function removeJobFromQueue(queue, job) {
    const index = queue.indexOf(job);
    if (index >= 0) {
        queue.splice(index, 1);
    }
}

/**
 * Resolves a cached, deduplicated, or newly queued central thumbnail request.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailRequestParams} request Request parameters.
 * @returns {Promise<ThumbnailClientResult>}
 */
function requestThumbnailFromRuntime(runtime, request) {
    if (isRuntimeDead(runtime) || request?.signal?.aborted) {
        return Promise.reject(createCodedError("aborted", "Thumbnail request was aborted."));
    }
    if (!runtime.thumbnailsApi) {
        return Promise.reject(
            createCodedError(
                "thumbnail_os_backend_unavailable",
                "Central thumbnail service is unavailable."
            )
        );
    }
    const size = normalizeSizeBucket(request?.size);
    const preserveAnimation = Boolean(request?.preserveAnimation);
    const target = resolveValidatedTargetFromRequest(request);
    if (target === null) {
        return Promise.resolve(
            Object.freeze({
                animated: false,
                mimeType: "application/octet-stream",
                status: "unsupported",
            })
        );
    }
    const targetKey = buildTargetKey(target);
    const cacheKey = buildThumbnailCacheKey(
        targetKey,
        request?.entry ?? null,
        size,
        preserveAnimation,
        request?.cacheBustToken ?? null
    );
    const cached = runtime.thumbnailCache.get(cacheKey);
    if (cached) {
        if (cached.kind === "error" && request?.bypassErrorCache) {
            runtime.thumbnailCache.delete(cacheKey);
        } else {
            runtime.thumbnailCache.delete(cacheKey);
            runtime.thumbnailCache.set(cacheKey, cached);
            if (cached.kind === "ready") {
                return Promise.resolve(acquireReadyResult(cached));
            }
            if (cached.kind === "unsupported") {
                return Promise.resolve(
                    Object.freeze({
                        animated: cached.animated,
                        mimeType: cached.mimeType,
                        status: "unsupported",
                    })
                );
            }
            return Promise.reject(cached.error);
        }
    }

    const priority = request?.priority === "high" ? "high" : "normal";
    let job = runtime.inflightThumbnails.get(cacheKey);
    if (!job) {
        job = {
            cacheBustToken: request?.cacheBustToken ?? null,
            cacheKey,
            cancelled: false,
            hostController: null,
            preserveAnimation,
            priority,
            queued: true,
            size,
            target,
            targetKey,
            waiters: new Set(),
        };
        runtime.inflightThumbnails.set(cacheKey, job);
        if (priority === "high") {
            runtime.highPriorityQueue.push(job);
        } else {
            runtime.normalPriorityQueue.push(job);
        }
    } else if (priority === "high" && job.queued && job.priority !== "high") {
        job.priority = "high";
        removeJobFromQueue(runtime.normalPriorityQueue, job);
        runtime.highPriorityQueue.push(job);
    }

    return new Promise((resolve, reject) => {
        const waiter = { cleanup() {}, reject, resolve };
        const externalSignal = request?.signal ?? null;
        if (externalSignal) {
            const onAbort = () => cancelWaiter(runtime, job, waiter);
            externalSignal.addEventListener("abort", onAbort, { once: true });
            waiter.cleanup = () => externalSignal.removeEventListener("abort", onAbort);
        }
        job.waiters.add(waiter);
        pumpQueue(runtime);
    });
}

/**
 * Resolves and validates the target descriptor from a `ThumbnailRequestParams` object.
 * @param {ThumbnailRequestParams | null | undefined} request Request parameters.
 * @returns {ThumbnailTarget | null}
 */
function resolveValidatedTargetFromRequest(request) {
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

/**
 * Executes one singleflight thumbnail RPC against `runtime.thumbnailsApi`.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Singleflight job.
 */
function runSingleflightJob(runtime, job) {
    if (!runtime.thumbnailsApi || isRuntimeDead(runtime) || job.cancelled) {
        settleJobError(runtime, job, createCodedError("aborted", "Thumbnail request was aborted."));
        return;
    }
    runtime.activeCount += 1;
    const hostController = new AbortController();
    job.hostController = hostController;
    const thumbnailsApi = runtime.thumbnailsApi;
    const requestOptions = {
        preserveAnimation: job.preserveAnimation,
        signal: hostController.signal,
        size: job.size,
        target: job.target,
        ...(job.cacheBustToken !== null ? { cacheBustToken: job.cacheBustToken } : {}),
    };
    void Promise.resolve()
        .then(() => thumbnailsApi.request(requestOptions))
        .then(
            (result) => settleJobSuccess(runtime, job, result),
            (error) => settleJobError(runtime, job, error)
        )
        .finally(() => {
            runtime.activeCount = Math.max(0, runtime.activeCount - 1);
            pumpQueue(runtime);
        });
}

/**
 * Rejects all waiters on `job` and caches non-abort operational errors for strict display.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Settling job.
 * @param {unknown} rawError Caught error.
 */
function settleJobError(runtime, job, rawError) {
    runtime.inflightThumbnails.delete(job.cacheKey);
    const normalizedError = normalizeThumbnailError(rawError);
    const code = extractErrorCode(normalizedError);
    if (!isRuntimeDead(runtime) && !job.cancelled && !NON_DIAGNOSTIC_ERROR_CODES.has(code)) {
        recordDiagnosticError(runtime, job.targetKey, normalizedError);
        storeCacheRecord(runtime, job.cacheKey, { error: normalizedError, kind: "error" });
    }
    for (const waiter of [...job.waiters]) {
        waiter.cleanup();
        waiter.reject(normalizedError);
    }
    job.waiters.clear();
}

/**
 * Stores a validated thumbnail result in the ref-counted LRU cache and settles all waiters.
 * Acquires waiter handles before cache insertion so overflow eviction never revokes the new URL.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Settling job.
 * @param {ThumbnailClientResult | null | undefined} rawResult Host thumbnail response.
 */
function settleJobSuccess(runtime, job, rawResult) {
    runtime.inflightThumbnails.delete(job.cacheKey);
    if (isRuntimeDead(runtime) || job.cancelled || job.waiters.size === 0) {
        if (rawResult?.status === "ready") {
            invokeReleaseSafe(rawResult.release);
        }
        return;
    }
    if (!rawResult || rawResult.status === "unsupported") {
        const unsupportedResult = rawResult && rawResult.status === "unsupported" ? rawResult : null;
        const unsupported = Object.freeze({
            animated: Boolean(unsupportedResult?.animated),
            mimeType: String(unsupportedResult?.mimeType ?? "application/octet-stream"),
            status: "unsupported",
        });
        storeCacheRecord(runtime, job.cacheKey, {
            animated: unsupported.animated,
            kind: "unsupported",
            mimeType: unsupported.mimeType,
        });
        for (const waiter of [...job.waiters]) {
            waiter.cleanup();
            waiter.resolve(unsupported);
        }
        job.waiters.clear();
        return;
    }
    if (!isSafeThumbnailUrl(rawResult.url)) {
        invokeReleaseSafe(rawResult.release);
        settleJobError(
            runtime,
            job,
            createCodedError(
                "thumbnail_invalid_output",
                "Thumbnail provider returned an unsafe or invalid image URL."
            )
        );
        return;
    }
    /** @type {CachedReadyThumbnailRecord} */
    const readyRecord = {
        animated: Boolean(rawResult.animated),
        cacheHit: Boolean(rawResult.cacheHit),
        contentType: String(rawResult.contentType ?? "image/png"),
        etag: String(rawResult.etag ?? ""),
        height: normalizePositiveDimension(rawResult.height),
        kind: "ready",
        pendingRelease: false,
        providerId: String(rawResult.providerId ?? ""),
        rawRelease: typeof rawResult.release === "function" ? rawResult.release : null,
        refCount: 0,
        sourceHeight: normalizeNullableDimension(rawResult.sourceHeight),
        sourceWidth: normalizeNullableDimension(rawResult.sourceWidth),
        url: rawResult.url,
        width: normalizePositiveDimension(rawResult.width),
    };
    const waiterDeliveries = [...job.waiters].map((waiter) => ({
        handle: acquireReadyResult(readyRecord),
        waiter,
    }));
    job.waiters.clear();
    storeCacheRecord(runtime, job.cacheKey, readyRecord);
    for (const delivery of waiterDeliveries) {
        delivery.waiter.cleanup();
        delivery.waiter.resolve(delivery.handle);
    }
}

/**
 * Inserts `record` at the MRU tail of `runtime.thumbnailCache` and evicts unreferenced overflow.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {string} cacheKey Target cache key.
 * @param {CachedThumbnailRecord} record Record to store.
 */
function storeCacheRecord(runtime, cacheKey, record) {
    const existing = runtime.thumbnailCache.get(cacheKey);
    if (existing) {
        runtime.thumbnailCache.delete(cacheKey);
        if (existing.kind === "ready") {
            if (existing.refCount > 0) {
                existing.pendingRelease = true;
            } else {
                invokeReleaseSafe(existing.rawRelease);
            }
        }
    }
    runtime.thumbnailCache.set(cacheKey, record);
    evictCacheOverflow(runtime, cacheKey);
}

/**
 * Evicts oldest entries from a FIFO/LRU `Map` until its size stays within `maxEntries`.
 * @template K, V
 * @param {Map<K, V>} cache Target map.
 * @param {number} maxEntries Maximum retained entries.
 */
function trimMapToCap(cache, maxEntries) {
    while (cache.size > maxEntries) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) {
            break;
        }
        cache.delete(oldestKey);
    }
}

/** @typedef {import("./fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_thumbnail_bindings.js").InspectorStageBindOptions} InspectorStageBindOptions */
/** @typedef {import("./file_browser_thumbnail_bindings.js").InspectorThumbnailBinding} InspectorThumbnailBinding */
/** @typedef {import("./file_browser_thumbnail_bindings.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("./file_browser_thumbnail_bindings.js").PaneThumbnailSlotSpec} PaneThumbnailSlotSpec */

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
 * @typedef {CachedReadyThumbnailRecord
 *   | { animated: boolean, kind: "unsupported", mimeType: string }
 *   | { error: Error & { code: string }, kind: "error" }
 * } CachedThumbnailRecord
 */

/**
 * @typedef {{
 *   cleanup: () => void,
 *   reject: (reason?: unknown) => void,
 *   resolve: (value: ThumbnailClientResult) => void,
 * }} ThumbnailWaiter
 */

/**
 * @typedef {{
 *   cacheBustToken: string | number | null,
 *   cacheKey: string,
 *   cancelled: boolean,
 *   hostController: AbortController | null,
 *   preserveAnimation: boolean,
 *   priority: "high" | "normal",
 *   queued: boolean,
 *   size: ThumbnailSizeBucket,
 *   target: ThumbnailTarget,
 *   targetKey: string,
 *   waiters: Set<ThumbnailWaiter>,
 * }} ThumbnailSingleflightJob
 */

/**
 * @typedef {{
 *   activeCount: number,
 *   activeInspectorBindings: Set<InspectorThumbnailBinding>,
 *   activePaneScopes: Set<PaneThumbnailScope>,
 *   disposed: boolean,
 *   highPriorityQueue: Array<ThumbnailSingleflightJob>,
 *   inflightPreviews: Map<string, Promise<FilePreview | null>>,
 *   inflightThumbnails: Map<string, ThumbnailSingleflightJob>,
 *   lifecycleSignal: AbortSignal | null,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   loggedErrorKeys: Set<string>,
 *   maxCacheEntries: number,
 *   maxConcurrent: number,
 *   maxPreviewCacheEntries: number,
 *   normalPriorityQueue: Array<ThumbnailSingleflightJob>,
 *   previewCache: Map<string, FilePreview>,
 *   previewsApi: Readonly<PluginPreviewsApi> | null,
 *   thumbnailCache: Map<string, CachedThumbnailRecord>,
 *   thumbnailsApi: Readonly<PluginThumbnailsApi> | null,
 * }} ThumbnailServiceRuntime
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

/**
 * @typedef {{
 *   context: ShellPluginContext | null | undefined,
 *   globalObject?: Record<string, any>,
 *   lifecycleSignal?: AbortSignal | null,
 *   logWarning?: (eventName: string, error: unknown) => void,
 *   maxCacheEntries?: number,
 *   maxConcurrent?: number,
 *   maxPreviewCacheEntries?: number,
 * }} ExplorerThumbnailServiceOptions
 */

/**
 * @typedef {{
 *   bindInspectorStage: (options: InspectorStageBindOptions) => InspectorThumbnailBinding,
 *   clearCache: () => void,
 *   clearErrorCache: () => void,
 *   createPaneScope: (options: { documentObject?: Document, globalObject?: Record<string, any>, scrollContainer?: HTMLElement | null }) => PaneThumbnailScope,
 *   dispose: () => void,
 *   hasPreviews: boolean,
 *   hasThumbnails: boolean,
 *   inspectEntryPreview: (entry: ExplorerEntry, mode: "system" | "vault", options?: { force?: boolean, signal?: AbortSignal | null }) => Promise<FilePreview | null>,
 *   requestThumbnail: (request: ThumbnailRequestParams) => Promise<ThumbnailClientResult>,
 *   restoreTrimmed: () => void,
 *   trimMemory: () => void,
 * }} ExplorerThumbnailService
 */
