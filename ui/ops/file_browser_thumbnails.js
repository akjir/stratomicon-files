// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Central Stratomicon thumbnail (`context.thumbnails.createPool`) and Tier B preview
 * (`context.previews`) coordinator for `stratomicon-files`.
 *
 * Delegates bounded concurrency, priority scheduling, singleflight deduplication, ref-counted
 * LRU `blob:` URL caching/revocation, and host `memory:trim` telemetry to Stratomicon `0.5.0`'s
 * `context.thumbnails.createPool`, while enforcing plugin-side path/URL guards, operational
 * error caching/deduplication, Tier B preview caching, and DOM view bindings.
 */

import {
    buildTargetKey,
    buildThumbnailCacheKey,
    clampPositiveInteger,
    createThumbnailCodedError,
    createThumbnailWarningLogger,
    createUnsupportedThumbnailResult,
    extractErrorMessage,
    extractThumbnailErrorCode,
    formatThumbnailErrorSummary,
    isNonDiagnosticThumbnailError,
    isRetryableThumbnailError,
    isSafeThumbnailUrl,
    normalizeCacheBustToken,
    normalizeSizeBucket,
    normalizeThumbnailError,
    resolveValidatedTargetFromRequest,
} from "../domain/file_browser_thumbnail_policy.js";
import {
    createManagedInspectorThumbnailBinding,
    createManagedPaneThumbnailScope,
} from "../views/file_browser_thumbnail_bindings.js";
import { createPreviewCacheController } from "./file_browser_preview_cache.js";

const DEFAULT_MAX_CACHE_ENTRIES = 96;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 4;
const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 64;
const MAX_ERROR_CACHE_ENTRIES = 128;
const MAX_LOGGED_ERROR_KEYS = 128;

/**
 * Creates the per-window central thumbnail and Tier B file preview coordinator backed by
 * Stratomicon `0.5.0`'s `context.thumbnails.createPool` and `context.previews.inspect`.
 * @param {ExplorerThumbnailServiceOptions} options Service dependencies and bounds.
 * @returns {ExplorerThumbnailService}
 */
export function createExplorerThumbnailService(options) {
    const context = options?.context ?? null;
    const thumbnailsApi =
        typeof context?.thumbnails?.createPool === "function" ? context.thumbnails : null;
    const previewsApi =
        typeof context?.previews?.inspect === "function" ? context.previews : null;
    const lifecycleSignal = options?.lifecycleSignal ?? null;
    const defaultGlobalObject = options?.globalObject ?? context?.globalObject ?? globalThis;
    const maxCacheEntries = clampPositiveInteger(options?.maxCacheEntries, DEFAULT_MAX_CACHE_ENTRIES);
    const maxConcurrent = clampPositiveInteger(options?.maxConcurrent, DEFAULT_MAX_CONCURRENT_REQUESTS);
    const bindingHelpers = Object.freeze({
        extractErrorCode: extractThumbnailErrorCode,
        extractErrorMessage,
        formatThumbnailErrorSummary,
        isRetryableThumbnailError,
        normalizeSizeBucket,
    });

    const createHostPool = () =>
        thumbnailsApi && !Boolean(lifecycleSignal?.aborted)
            ? thumbnailsApi.createPool({ maxConcurrent, maxEntries: maxCacheEntries })
            : null;

    /** @type {ThumbnailServiceRuntime} */
    const runtime = {
        activeInspectorBindings: new Set(),
        activePaneScopes: new Set(),
        cacheEpoch: 0,
        createHostPool,
        disposed: Boolean(lifecycleSignal?.aborted),
        errorCache: new Map(),
        lifecycleSignal,
        logWarning: createThumbnailWarningLogger(context, options?.logWarning),
        loggedErrorKeys: new Set(),
        maxCacheEntries,
        pool: createHostPool(),
        previewCache: null,
        thumbnailsApi,
        trimEpoch: 0,
        unsupportedCache: new Map(),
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
    const retryErroredSlots = () => {
        if (isDead()) {
            return;
        }
        for (const scope of [...runtime.activePaneScopes]) {
            scope.retryErroredSlots?.();
        }
    };
    const clearErrorCache = (clearOptions = {}) => {
        runtime.loggedErrorKeys.clear();
        runtime.errorCache.clear();
        if (clearOptions?.retryMounted === false) {
            return;
        }
        retryErroredSlots();
    };
    const clearCache = () => clearRuntimeCache(runtime);

    const trimMemory = () => {
        if (runtime.disposed) {
            return;
        }
        runtime.trimEpoch += 1;
        for (const scope of [...runtime.activePaneScopes]) {
            scope.trimMemory();
        }
        for (const binding of [...runtime.activeInspectorBindings]) {
            binding.trimMemory();
        }
        try {
            runtime.pool?.trimMemory?.();
        } catch {
            // Ignore host pool trim errors during memory pressure cleanup.
        }
        if (typeof runtime.thumbnailsApi?.trimMemory === "function") {
            try {
                runtime.thumbnailsApi.trimMemory();
            } catch {
                // Ignore host trimMemory errors during memory pressure cleanup.
            }
        }
        runtime.errorCache.clear();
        runtime.unsupportedCache.clear();
        runtime.loggedErrorKeys.clear();
        runtime.previewCache?.clear();
    };

    const restoreTrimmed = (restoreOptions = {}) => {
        if (isDead()) {
            return;
        }
        for (const scope of [...runtime.activePaneScopes]) {
            scope.restoreIfTrimmed(restoreOptions);
        }
        for (const binding of [...runtime.activeInspectorBindings]) {
            binding.restoreIfTrimmed(restoreOptions);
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
        retryErroredSlots,
        trimMemory,
    };
}

function clearRuntimeCache(runtime) {
    runtime.cacheEpoch += 1;
    runtime.trimEpoch += 1;
    runtime.loggedErrorKeys.clear();
    runtime.errorCache.clear();
    runtime.unsupportedCache.clear();
    runtime.previewCache?.clear();
    disposeHostPoolSafe(runtime);
    if (!isRuntimeDead(runtime)) {
        runtime.pool = runtime.createHostPool();
    }
}

function disposeHostPoolSafe(runtime) {
    if (runtime.pool === null) {
        return;
    }
    const previousPool = runtime.pool;
    runtime.pool = null;
    try {
        previousPool.dispose();
    } catch {
        // Ignore host pool disposal errors during reset or teardown.
    }
}

function disposeThumbnailServiceRuntime(runtime) {
    if (runtime.disposed) {
        return;
    }
    runtime.disposed = true;
    runtime.cacheEpoch += 1;
    runtime.trimEpoch += 1;
    for (const scope of [...runtime.activePaneScopes]) {
        scope.dispose();
    }
    runtime.activePaneScopes.clear();
    for (const binding of [...runtime.activeInspectorBindings]) {
        binding.dispose();
    }
    runtime.activeInspectorBindings.clear();
    disposeHostPoolSafe(runtime);
    runtime.loggedErrorKeys.clear();
    runtime.errorCache.clear();
    runtime.unsupportedCache.clear();
    runtime.previewCache?.clear();
}

function isRuntimeDead(runtime) {
    return runtime.disposed || Boolean(runtime.lifecycleSignal?.aborted);
}

function recordDiagnosticError(runtime, targetKey, error) {
    const code = extractThumbnailErrorCode(error);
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

async function requestThumbnailFromRuntime(runtime, request) {
    if (isRuntimeDead(runtime) || request?.signal?.aborted) {
        throw createThumbnailCodedError("aborted", "Thumbnail request was aborted.");
    }
    const activePool = runtime.pool;
    if (!runtime.thumbnailsApi || activePool === null) {
        throw createThumbnailCodedError(
            "thumbnail_os_backend_unavailable",
            "Central thumbnail service is unavailable."
        );
    }
    const entry = request?.entry ?? null;
    if (
        entry !== null &&
        (entry.isSymlink === true ||
            entry.isDir === true ||
            (entry.trashId !== null && entry.trashId !== undefined))
    ) {
        return createUnsupportedThumbnailResult();
    }
    const size = normalizeSizeBucket(request?.size);
    const preserveAnimation = Boolean(request?.preserveAnimation);
    const target = resolveValidatedTargetFromRequest(request);
    if (target === null) {
        return createUnsupportedThumbnailResult();
    }
    const cacheBustToken = normalizeCacheBustToken(request?.cacheBustToken);
    const targetKey = buildTargetKey(target);
    const policyCacheKey = buildThumbnailCacheKey(
        targetKey,
        entry,
        size,
        preserveAnimation,
        cacheBustToken
    );

    const cachedError = runtime.errorCache.get(policyCacheKey);
    if (cachedError) {
        if (request?.bypassErrorCache) {
            runtime.errorCache.delete(policyCacheKey);
        } else {
            throw cachedError;
        }
    }
    const cachedUnsupported = runtime.unsupportedCache.get(policyCacheKey);
    if (cachedUnsupported) {
        return createUnsupportedThumbnailResult(cachedUnsupported.animated, cachedUnsupported.mimeType);
    }

    const requestEpoch = runtime.cacheEpoch;
    const requestTrimEpoch = runtime.trimEpoch;
    const poolPriority = request?.priority === "high" ? "high" : "low";
    const poolRequest = {
        preserveAnimation,
        size,
        target,
        ...(cacheBustToken !== null ? { cacheBustToken } : {}),
    };

    const composedSignal = createComposedSignal(runtime.lifecycleSignal, request?.signal ?? null);
    try {
        const handle = await activePool.acquire(poolRequest, {
            priority: poolPriority,
            signal: composedSignal.signal,
        });
        if (isRuntimeDead(runtime) || request?.signal?.aborted || requestEpoch !== runtime.cacheEpoch) {
            if (handle !== null) {
                try {
                    handle.release();
                } catch {
                    // Ignore release errors during abort or cache-epoch teardown.
                }
            }
            throw createThumbnailCodedError("aborted", "Thumbnail request was aborted.");
        }
        if (handle === null) {
            const unsupported = createUnsupportedThumbnailResult();
            if (requestEpoch === runtime.cacheEpoch && requestTrimEpoch === runtime.trimEpoch) {
                storeBoundedMapEntry(
                    runtime.unsupportedCache,
                    policyCacheKey,
                    { animated: unsupported.animated, mimeType: unsupported.mimeType },
                    runtime.maxCacheEntries
                );
            }
            return unsupported;
        }
        if (!isSafeThumbnailUrl(handle.url)) {
            try {
                handle.release();
            } catch {
                // Ignore release errors on rejected unsafe URLs.
            }
            try {
                handle.result?.release?.();
            } catch {
                // Ignore underlying result revocation errors on rejected unsafe URLs.
            }
            throw createThumbnailCodedError(
                "thumbnail_invalid_output",
                "Thumbnail provider returned an unsafe or invalid image URL."
            );
        }
        return Object.freeze({
            ...handle.result,
            release: handle.release,
            status: "ready",
            url: handle.url,
        });
    } catch (rawError) {
        const normalizedError = normalizeThumbnailError(rawError);
        const code = extractThumbnailErrorCode(normalizedError);
        if (
            !isRuntimeDead(runtime) &&
            requestEpoch === runtime.cacheEpoch &&
            requestTrimEpoch === runtime.trimEpoch &&
            !request?.signal?.aborted &&
            !isNonDiagnosticThumbnailError(code)
        ) {
            recordDiagnosticError(runtime, targetKey, normalizedError);
            storeBoundedMapEntry(
                runtime.errorCache,
                policyCacheKey,
                normalizedError,
                MAX_ERROR_CACHE_ENTRIES
            );
        }
        throw normalizedError;
    } finally {
        composedSignal.cleanup();
    }
}

/**
 * Composes `lifecycleSignal` and an optional caller `requestSignal` into one abort signal with
 * deterministic listener teardown when `AbortSignal.any` is unavailable.
 * @param {AbortSignal | null | undefined} lifecycleSignal Service lifecycle signal.
 * @param {AbortSignal | null | undefined} requestSignal Optional caller request signal.
 * @returns {{ cleanup: () => void, signal: AbortSignal | null }}
 */
function createComposedSignal(lifecycleSignal, requestSignal) {
    if (!lifecycleSignal && !requestSignal) {
        return { cleanup() {}, signal: null };
    }
    if (!lifecycleSignal) {
        return { cleanup() {}, signal: requestSignal ?? null };
    }
    if (!requestSignal || lifecycleSignal === requestSignal) {
        return { cleanup() {}, signal: lifecycleSignal };
    }
    if (typeof AbortSignal.any === "function") {
        return { cleanup() {}, signal: AbortSignal.any([lifecycleSignal, requestSignal]) };
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (lifecycleSignal.aborted || requestSignal.aborted) {
        controller.abort();
        return { cleanup() {}, signal: controller.signal };
    }
    lifecycleSignal.addEventListener("abort", onAbort, { once: true });
    requestSignal.addEventListener("abort", onAbort, { once: true });
    return {
        cleanup() {
            lifecycleSignal.removeEventListener("abort", onAbort);
            requestSignal.removeEventListener("abort", onAbort);
        },
        signal: controller.signal,
    };
}

function storeBoundedMapEntry(map, key, value, maxSize) {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= maxSize) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) {
            map.delete(oldestKey);
        }
    }
    map.set(key, value);
}

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */
/** @typedef {import("./file_browser_preview_cache.js").PreviewCacheController} PreviewCacheController */
/** @typedef {import("../views/file_browser_thumbnail_bindings.js").InspectorStageBindOptions} InspectorStageBindOptions */
/** @typedef {import("../views/file_browser_thumbnail_bindings.js").InspectorThumbnailBinding} InspectorThumbnailBinding */
/** @typedef {import("../views/file_browser_thumbnail_bindings.js").PaneThumbnailScope} PaneThumbnailScope */
/** @typedef {import("../views/file_browser_thumbnail_bindings.js").PaneThumbnailSlotSpec} PaneThumbnailSlotSpec */
/** @typedef {import("../domain/file_browser_thumbnail_policy.js").ThumbnailRequestParams} ThumbnailRequestParams */

/**
 * @typedef {{
 *   activeInspectorBindings: Set<InspectorThumbnailBinding>,
 *   activePaneScopes: Set<PaneThumbnailScope>,
 *   cacheEpoch: number,
 *   createHostPool: () => Readonly<PluginThumbnailPool> | null,
 *   disposed: boolean,
 *   errorCache: Map<string, Error & { code: string }>,
 *   lifecycleSignal: AbortSignal | null,
 *   logWarning: (eventName: string, error: unknown) => void,
 *   loggedErrorKeys: Set<string>,
 *   maxCacheEntries: number,
 *   pool: Readonly<PluginThumbnailPool> | null,
 *   previewCache: PreviewCacheController | null,
 *   thumbnailsApi: Readonly<PluginThumbnailsApi> | null,
 *   trimEpoch: number,
 *   unsupportedCache: Map<string, { animated: boolean, mimeType: string }>,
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
 *   clearErrorCache: (options?: { retryMounted?: boolean }) => void,
 *   createPaneScope: (options: { documentObject?: Document, globalObject?: Record<string, any>, scrollContainer?: HTMLElement | null }) => PaneThumbnailScope,
 *   dispose: () => void,
 *   hasPreviews: boolean,
 *   hasThumbnails: boolean,
 *   inspectEntryPreview: (entry: ExplorerEntry, mode: "system" | "vault", options?: { force?: boolean, signal?: AbortSignal | null }) => Promise<FilePreview | null>,
 *   requestThumbnail: (request: ThumbnailRequestParams) => Promise<ThumbnailClientResult>,
 *   restoreTrimmed: (options?: import("../views/file_browser_thumbnail_bindings.js").ThumbnailRestoreOptions) => void,
 *   retryErroredSlots: () => void,
 *   trimMemory: () => void,
 * }} ExplorerThumbnailService
 */
