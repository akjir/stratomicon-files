// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tier B structured file preview (`context.previews.inspect`) payload normalization,
 * singleflight deduplication, and monotonic epoch-guarded LRU caching for `stratomicon-files`.
 */

import { isSafeVaultRelativePath, stripControlCharacters } from "../domain/file_browser_path_security.js";
import {
    buildPreviewCacheKey,
    isPreviewInspectableEntry,
    normalizeBareMimeType,
    normalizeNullableDimension,
    resolveThumbnailTarget,
} from "../domain/file_browser_thumbnail_policy.js";

const MAX_PREVIEW_EXCERPT_LINES = 16;
const MAX_PREVIEW_LINE_CHARS = 200;
const MAX_PREVIEW_METADATA_CHIPS = 12;
const MAX_PREVIEW_SAMPLE_ITEMS = 20;
const VALID_PREVIEW_KINDS = Object.freeze(
    new Set(["archive", "audio", "binary", "document", "folder", "image", "pdf", "text", "video"])
);

/**
 * Creates the singleflight, epoch-guarded LRU cache controller for Tier B `context.previews.inspect`.
 * @param {PreviewCacheControllerOptions} options Controller dependencies and capacity bounds.
 * @returns {PreviewCacheController}
 */
export function createPreviewCacheController(options) {
    const { getCacheEpoch, isDead, maxEntries, previewsApi } = options;
    /** @type {Map<string, Promise<FilePreview | null>>} */
    const inflightPreviews = new Map();
    /** @type {Map<string, FilePreview>} */
    const previewCache = new Map();
    let clearEpoch = 0;

    const clear = () => {
        clearEpoch += 1;
        previewCache.clear();
        inflightPreviews.clear();
    };

    /**
     * Fetches and caches a sanitized Tier B `FilePreview` for `entry` with singleflight dedup.
     * Guards `inflightPreviews` deletion by promise identity and skips stale cache writes when
     * `getCacheEpoch()` advances before settlement.
     * @param {ExplorerEntry} entry Candidate explorer entry.
     * @param {"system" | "vault"} mode Active backend mode.
     * @param {{ force?: boolean, signal?: AbortSignal | null }} [inspectOptions] Options.
     * @returns {Promise<FilePreview | null>}
     */
    const inspect = async (entry, mode, inspectOptions = {}) => {
        if (
            isDead() ||
            !previewsApi ||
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
        if (!inspectOptions?.force && previewCache.has(cacheKey)) {
            const cached = previewCache.get(cacheKey);
            if (cached) {
                previewCache.delete(cacheKey);
                previewCache.set(cacheKey, cached);
                return cached;
            }
        }
        let pending = inflightPreviews.get(cacheKey);
        if (!pending) {
            const requestEpoch = getCacheEpoch();
            const requestClearEpoch = clearEpoch;
            const nextPending = Promise.resolve()
                .then(() => previewsApi.inspect({ target }))
                .then((raw) => {
                    if (inflightPreviews.get(cacheKey) === nextPending) {
                        inflightPreviews.delete(cacheKey);
                    }
                    if (isDead()) {
                        return null;
                    }
                    const normalized = normalizeFilePreview(raw);
                    if (
                        normalized !== null &&
                        requestClearEpoch === clearEpoch &&
                        requestEpoch === getCacheEpoch()
                    ) {
                        previewCache.delete(cacheKey);
                        previewCache.set(cacheKey, normalized);
                        trimMapToCap(previewCache, maxEntries);
                    }
                    return normalized;
                })
                .catch(() => {
                    if (inflightPreviews.get(cacheKey) === nextPending) {
                        inflightPreviews.delete(cacheKey);
                    }
                    return null;
                });
            inflightPreviews.set(cacheKey, nextPending);
            pending = nextPending;
        }
        const result = await pending;
        if (isDead() || inspectOptions?.signal?.aborted) {
            return null;
        }
        return result;
    };

    return {
        clear,
        hasPreviews: previewsApi !== null,
        inspect,
    };
}

/**
 * Sanitizes and bounds a raw `FilePreview` DTO returned by `context.previews.inspect`.
 * @param {unknown} raw Raw host preview payload.
 * @returns {FilePreview | null}
 */
export function normalizeFilePreview(raw) {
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

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */

/**
 * @typedef {{
 *   getCacheEpoch: () => number,
 *   isDead: () => boolean,
 *   maxEntries: number,
 *   previewsApi: Readonly<PluginPreviewsApi> | null,
 * }} PreviewCacheControllerOptions
 */

/**
 * @typedef {{
 *   clear: () => void,
 *   hasPreviews: boolean,
 *   inspect: (
 *     entry: ExplorerEntry,
 *     mode: "system" | "vault",
 *     inspectOptions?: { force?: boolean, signal?: AbortSignal | null }
 *   ) => Promise<FilePreview | null>,
 * }} PreviewCacheController
 */
