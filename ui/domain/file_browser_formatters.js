// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure human-readable file/timestamp/error formatters, selection byte summaries, and bounded
 * file-open option builders for `stratomicon-files`.
 */

import { measureUtf8ByteLength, stripControlCharacters } from "./file_browser_path_security.js";
import { classifyFileCategory, resolveLowercaseExtension } from "./file_browser_sort.js";

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const MAX_ERROR_LENGTH = 240;
const MAX_OPEN_MIME_TYPE_LENGTH = 128;
const MAX_OPEN_SIBLINGS = 4096;
const MAX_OPEN_SIBLINGS_UTF8_BYTES = 524_288;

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
