// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Central Stratomicon thumbnail (`context.thumbnails`) and Tier B preview (`context.previews`)
 * coordinator for `stratomicon-files`.
 *
 * Enforces bounded concurrency (`plugin-bridge/1` safe), priority queuing (Inspector/Quick Preview
 * ahead of Grid/List), singleflight deduplication, epoch-guarded ref-counted LRU `blob:` URL
 * caching and revocation, strict ADR-0004 error propagation (zero `<canvas>` or raw-byte fallback),
 * and memory-trim restoration.
 */

import { createPreviewCacheController } from "./file_browser_preview_cache.js";
import {
    createManagedInspectorThumbnailBinding,
    createManagedPaneThumbnailScope,
} from "./file_browser_thumbnail_bindings.js";
import {
    buildTargetKey,
    buildThumbnailCacheKey,
    clampPositiveInteger,
    createCachedReadyRecord,
    createCodedError,
    createThumbnailWarningLogger,
    createUnsupportedThumbnailResult,
    extractErrorCode,
    extractErrorMessage,
    formatThumbnailErrorSummary,
    isNonDiagnosticThumbnailError,
    isPreviewInspectableEntry,
    isRetryableThumbnailError,
    isSafeThumbnailUrl,
    isThumbnailEligibleEntry,
    normalizeCacheBustToken,
    normalizeSizeBucket,
    normalizeThumbnailError,
    resolveThumbnailTarget,
    resolveValidatedTargetFromRequest,
} from "./file_browser_thumbnail_policy.js";

const DEFAULT_MAX_CACHE_ENTRIES = 96;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 4;
const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 64;
const MAX_LOGGED_ERROR_KEYS = 128;

export {
    formatThumbnailErrorSummary,
    isPreviewInspectableEntry,
    isRetryableThumbnailError,
    isSafeThumbnailUrl,
    isThumbnailEligibleEntry,
    normalizeCacheBustToken,
    resolveThumbnailTarget,
};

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
        cacheEpoch: 0,
        disposed: Boolean(lifecycleSignal?.aborted),
        highPriorityQueue: [],
        inflightThumbnails: new Map(),
        lifecycleSignal,
        logWarning: createThumbnailWarningLogger(context, options?.logWarning),
        loggedErrorKeys: new Set(),
        maxCacheEntries: clampPositiveInteger(options?.maxCacheEntries, DEFAULT_MAX_CACHE_ENTRIES),
        maxConcurrent: clampPositiveInteger(options?.maxConcurrent, DEFAULT_MAX_CONCURRENT_REQUESTS),
        normalPriorityQueue: [],
        orphanedThumbnails: new Set(),
        previewCache: null,
        thumbnailCache: new Map(),
        thumbnailsApi,
    };

    const isDead = () => isRuntimeDead(runtime);
    const previewCache = createPreviewCacheController({
        getCacheEpoch: () => runtime.cacheEpoch,
        isDead,
        maxEntries: clampPositiveInteger(
            options?.maxPreviewCacheEntries,
            DEFAULT_MAX_PREVIEW_CACHE_ENTRIES
        ),
        previewsApi,
    });
    runtime.previewCache = previewCache;

    const requestThumbnail = (request) => requestThumbnailFromRuntime(runtime, request);
    const inspectEntryPreview = (entry, mode, inspectOptions = {}) =>
        previewCache.inspect(entry, mode, inspectOptions);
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

    const dispose = () => {
        if (typeof lifecycleSignal?.removeEventListener === "function") {
            lifecycleSignal.removeEventListener("abort", dispose);
        }
        disposeThumbnailServiceRuntime(runtime);
    };

    if (!runtime.disposed && typeof lifecycleSignal?.addEventListener === "function") {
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
        hasPreviews: previewCache.hasPreviews,
        hasThumbnails: thumbnailsApi !== null,
        inspectEntryPreview,
        requestThumbnail,
        restoreTrimmed,
        trimMemory,
    };
}

/** @param {ThumbnailSingleflightJob} job @param {string} message */
function abortAndRejectJob(job, message) {
    job.cancelled = true;
    job.queued = false;
    if (job.hostController !== null) {
        try {
            job.hostController.abort();
        } catch {
            // Ignore abort failures during shutdown.
        }
    }
    for (const waiter of [...job.waiters]) {
        waiter.cleanup();
        waiter.reject(createCodedError("aborted", message));
    }
    job.waiters.clear();
}

/**
 * Acquires a ref-counted handle for a cached ready thumbnail record, evicting excess unreferenced
 * cache entries immediately when `release()` drops `refCount` to `0` above `maxCacheEntries`.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {CachedReadyThumbnailRecord} record Cached ready record.
 * @returns {Extract<ThumbnailClientResult, { status: "ready" }>}
 */
function acquireReadyResult(runtime, record) {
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
            if (record.refCount !== 0) {
                return;
            }
            if (record.pendingRelease) {
                record.pendingRelease = false;
                invokeReleaseSafe(record.rawRelease);
            } else if (runtime.thumbnailCache.size > runtime.maxCacheEntries) {
                evictCacheOverflow(runtime, null);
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
    deleteInflightThumbnailJob(runtime, job);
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
 * Clears all cached thumbnail and preview entries, advances `cacheEpoch`, detaches active inflight
 * jobs into `orphanedThumbnails` so post-clear requests cannot join them, and revokes unreferenced
 * `blob:` URLs immediately.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function clearRuntimeCache(runtime) {
    runtime.cacheEpoch += 1;
    runtime.loggedErrorKeys.clear();
    runtime.previewCache?.clear();
    for (const job of runtime.inflightThumbnails.values()) {
        runtime.orphanedThumbnails.add(job);
    }
    runtime.inflightThumbnails.clear();
    for (const [key, record] of runtime.thumbnailCache) {
        runtime.thumbnailCache.delete(key);
        releaseCachedRecord(record);
    }
}

/** @param {ThumbnailServiceRuntime} runtime */
function clearRuntimeErrorCache(runtime) {
    runtime.loggedErrorKeys.clear();
    for (const [key, record] of runtime.thumbnailCache) {
        if (record.kind === "error") {
            runtime.thumbnailCache.delete(key);
        }
    }
}

/** @param {ThumbnailServiceRuntime} runtime @param {ThumbnailSingleflightJob} job */
function deleteInflightThumbnailJob(runtime, job) {
    if (runtime.inflightThumbnails.get(job.cacheKey) === job) {
        runtime.inflightThumbnails.delete(job.cacheKey);
    }
    runtime.orphanedThumbnails.delete(job);
}

/**
 * Disposes all in-flight and orphaned jobs, pane scopes, inspector bindings, and cached object URLs
 * idempotently.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 */
function disposeThumbnailServiceRuntime(runtime) {
    if (runtime.disposed) {
        return;
    }
    runtime.disposed = true;
    const activeJobs = new Set([
        ...runtime.inflightThumbnails.values(),
        ...runtime.orphanedThumbnails,
    ]);
    for (const job of activeJobs) {
        abortAndRejectJob(job, "Thumbnail service disposed.");
    }
    runtime.inflightThumbnails.clear();
    runtime.orphanedThumbnails.clear();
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
 * @param {string | null} protectedKey Cache key just inserted, or `null` during release eviction.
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

/** @param {(() => void) | null | undefined} releaseCallback */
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

/** @param {ThumbnailServiceRuntime} runtime @returns {boolean} */
function isRuntimeDead(runtime) {
    return runtime.disposed || Boolean(runtime.lifecycleSignal?.aborted);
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
            deleteInflightThumbnailJob(runtime, nextJob);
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
    if (isNonDiagnosticThumbnailError(code)) {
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

/** @param {CachedThumbnailRecord} record */
function releaseCachedRecord(record) {
    if (record.kind !== "ready") {
        return;
    }
    if (record.refCount > 0) {
        record.pendingRelease = true;
    } else {
        invokeReleaseSafe(record.rawRelease);
    }
}

/** @param {Array<ThumbnailSingleflightJob>} queue @param {ThumbnailSingleflightJob} job */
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
        return Promise.resolve(createUnsupportedThumbnailResult());
    }
    const cacheBustToken = normalizeCacheBustToken(request?.cacheBustToken);
    const targetKey = buildTargetKey(target);
    const cacheKey = buildThumbnailCacheKey(
        targetKey,
        request?.entry ?? null,
        size,
        preserveAnimation,
        cacheBustToken
    );
    const cached = runtime.thumbnailCache.get(cacheKey);
    if (cached) {
        if (cached.kind === "error" && request?.bypassErrorCache) {
            runtime.thumbnailCache.delete(cacheKey);
        } else {
            runtime.thumbnailCache.delete(cacheKey);
            runtime.thumbnailCache.set(cacheKey, cached);
            if (cached.kind === "ready") {
                return Promise.resolve(acquireReadyResult(runtime, cached));
            }
            if (cached.kind === "unsupported") {
                return Promise.resolve(createUnsupportedThumbnailResult(cached.animated, cached.mimeType));
            }
            return Promise.reject(cached.error);
        }
    }

    const priority = request?.priority === "high" ? "high" : "normal";
    let job = runtime.inflightThumbnails.get(cacheKey);
    if (job && job.cacheEpoch !== runtime.cacheEpoch) {
        runtime.inflightThumbnails.delete(cacheKey);
        runtime.orphanedThumbnails.add(job);
        job = undefined;
    }
    if (!job) {
        job = {
            cacheBustToken,
            cacheEpoch: runtime.cacheEpoch,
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
 * Rejects all waiters on `job` and caches non-abort operational errors for the active `cacheEpoch`.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Settling job.
 * @param {unknown} rawError Caught error.
 */
function settleJobError(runtime, job, rawError) {
    deleteInflightThumbnailJob(runtime, job);
    const normalizedError = normalizeThumbnailError(rawError);
    const code = extractErrorCode(normalizedError);
    if (
        !isRuntimeDead(runtime) &&
        !job.cancelled &&
        job.cacheEpoch === runtime.cacheEpoch &&
        !isNonDiagnosticThumbnailError(code)
    ) {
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
 * Stores a validated thumbnail result in the ref-counted LRU cache when `job.cacheEpoch` still
 * matches `runtime.cacheEpoch`, and settles all waiters without leaking stale `blob:` URLs.
 * @param {ThumbnailServiceRuntime} runtime Service runtime.
 * @param {ThumbnailSingleflightJob} job Settling job.
 * @param {ThumbnailClientResult | null | undefined} rawResult Host thumbnail response.
 */
function settleJobSuccess(runtime, job, rawResult) {
    deleteInflightThumbnailJob(runtime, job);
    if (isRuntimeDead(runtime) || job.cancelled || job.waiters.size === 0) {
        if (rawResult?.status === "ready") {
            invokeReleaseSafe(rawResult.release);
        }
        return;
    }
    const isCurrentEpoch = job.cacheEpoch === runtime.cacheEpoch;
    if (!rawResult || rawResult.status === "unsupported") {
        const unsupportedResult = rawResult && rawResult.status === "unsupported" ? rawResult : null;
        const unsupported = createUnsupportedThumbnailResult(
            unsupportedResult?.animated,
            unsupportedResult?.mimeType
        );
        if (isCurrentEpoch) {
            storeCacheRecord(runtime, job.cacheKey, {
                animated: unsupported.animated,
                kind: "unsupported",
                mimeType: unsupported.mimeType,
            });
        }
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
    const readyRecord = createCachedReadyRecord(rawResult, !isCurrentEpoch);
    const waiterDeliveries = [...job.waiters].map((waiter) => ({
        handle: acquireReadyResult(runtime, readyRecord),
        waiter,
    }));
    job.waiters.clear();
    if (isCurrentEpoch) {
        storeCacheRecord(runtime, job.cacheKey, readyRecord);
    }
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
        releaseCachedRecord(existing);
    }
    runtime.thumbnailCache.set(cacheKey, record);
    evictCacheOverflow(runtime, cacheKey);
}

/** @typedef {import("./fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_preview_cache.js").PreviewCacheController} PreviewCacheController */
/** @typedef {import("./file_browser_thumbnail_bindings.js").InspectorStageBindOptions} InspectorStageBindOptions */
/** @typedef {import("./file_browser_thumbnail_bindings.js").InspectorThumbnailBinding} InspectorThumbnailBinding */
/** @typedef {import("./file_browser_thumbnail_bindings.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("./file_browser_thumbnail_bindings.js").PaneThumbnailSlotSpec} PaneThumbnailSlotSpec */
/** @typedef {import("./file_browser_thumbnail_policy.js").CachedReadyThumbnailRecord} CachedReadyThumbnailRecord */
/** @typedef {import("./file_browser_thumbnail_policy.js").ThumbnailRequestParams} ThumbnailRequestParams */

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
 *   cacheEpoch: number,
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
 *   cacheEpoch: number,
 *   disposed: boolean,
 *   highPriorityQueue: Array<ThumbnailSingleflightJob>,
 *   inflightThumbnails: Map<string, ThumbnailSingleflightJob>,
 *   lifecycleSignal: AbortSignal | null,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   loggedErrorKeys: Set<string>,
 *   maxCacheEntries: number,
 *   maxConcurrent: number,
 *   normalPriorityQueue: Array<ThumbnailSingleflightJob>,
 *   orphanedThumbnails: Set<ThumbnailSingleflightJob>,
 *   previewCache: PreviewCacheController | null,
 *   thumbnailCache: Map<string, CachedThumbnailRecord>,
 *   thumbnailsApi: Readonly<PluginThumbnailsApi> | null,
 * }} ThumbnailServiceRuntime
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
