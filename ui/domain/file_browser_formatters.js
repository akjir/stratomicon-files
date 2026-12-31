// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure human-readable file/timestamp/error formatters, selection byte summaries, and bounded
 * file-open option builders for `stratomicon-files`.
 */

import { stripControlCharacters } from "./file_browser_path_security.js";
import { classifyExtensionCategory, resolveLowercaseExtension } from "./file_browser_sort.js";

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const MAX_ERROR_LENGTH = 240;
const MAX_OPEN_MIME_TYPE_LENGTH = 128;
const MAX_OPEN_SIBLINGS = 4096;
const MAX_OPEN_SIBLINGS_UTF8_BYTES = 524_288;

let cachedDayEndMs = Number.NEGATIVE_INFINITY;
let cachedDayStartMs = Number.POSITIVE_INFINITY;

/**
 * Returns a bounded contiguous slice of `paths` centered around `currentIndex` within both item-count
 * and JSON-serialized UTF-8 byte limits so `plugin-bridge/1` file-open RPCs never exceed host payload caps.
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
        let totalBytes = 2;
        for (let index = 0; index < paths.length; index += 1) {
            totalBytes += measureJsonStringUtf8Bytes(paths[index]) + (index === 0 ? 2 : 3);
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
    resolveLocalDayBounds(safeNowMs);
    const sameDay = epochMs >= cachedDayStartMs && epochMs < cachedDayEndMs;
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
    const category = classifyExtensionCategory(extension);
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
    const yearShort = formatTwoDigits(Math.abs(date.getFullYear()) % 100);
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
    const minutes = formatTwoDigits(date.getMinutes());
    return `${hours12}:${minutes} ${suffix}`;
}

/**
 * Formats a non-negative integer `0..99` as a two-digit string without `.padStart`.
 * @param {number} value Two-digit integer.
 * @returns {string}
 */
function formatTwoDigits(value) {
    return value < 10 ? `0${value}` : String(value);
}

/**
 * Measures the exact UTF-8 byte length of `text` after JSON string escaping (excluding outer quotes)
 * without allocating any intermediate strings or buffers.
 * @param {string} text Candidate string.
 * @returns {number}
 */
function measureJsonStringUtf8Bytes(text) {
    if (typeof text !== "string" || text.length === 0) {
        return 0;
    }
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            if (code === 0x22 || code === 0x5c) {
                bytes += 2;
            } else if (code < 0x20) {
                bytes +=
                    code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
                        ? 2
                        : 6;
            } else {
                bytes += 1;
            }
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdfff) {
            if (code <= 0xdbff && index + 1 < text.length) {
                const nextCode = text.charCodeAt(index + 1);
                if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
                    bytes += 4;
                    index += 1;
                    continue;
                }
            }
            bytes += 6;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/**
 * Updates the single-entry cached local calendar day `[dayStartMs, dayEndMs)` when `nowMs` falls outside it.
 * @param {number} nowMs Finite reference epoch milliseconds.
 */
function resolveLocalDayBounds(nowMs) {
    if (nowMs >= cachedDayStartMs && nowMs < cachedDayEndMs) {
        return;
    }
    let referenceDate = new Date(nowMs);
    if (Number.isNaN(referenceDate.getTime())) {
        referenceDate = new Date();
    }
    referenceDate.setHours(0, 0, 0, 0);
    cachedDayStartMs = referenceDate.getTime();
    referenceDate.setDate(referenceDate.getDate() + 1);
    referenceDate.setHours(0, 0, 0, 0);
    cachedDayEndMs = referenceDate.getTime();
}

/**
 * Expands a balanced contiguous window around `currentIndex` within `maxCount` and `maxUtf8Bytes`
 * using exact JSON array byte accounting (`[]`, quotes, `,` separators, and string escapes).
 * @param {ReadonlyArray<string>} paths Validated sibling paths.
 * @param {number} currentIndex Opened entry index.
 * @param {number} maxCount Maximum retained sibling count.
 * @param {number} maxUtf8Bytes Maximum retained JSON-serialized UTF-8 byte budget.
 * @returns {Array<string> | null}
 */
function sliceBoundedSiblingWindow(paths, currentIndex, maxCount, maxUtf8Bytes) {
    const currentBytes = measureJsonStringUtf8Bytes(paths[currentIndex]) + 4;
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
        const firstBytes = measureJsonStringUtf8Bytes(paths[firstIndex]) + 3;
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
        const otherBytes = measureJsonStringUtf8Bytes(paths[otherIndex]) + 3;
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
