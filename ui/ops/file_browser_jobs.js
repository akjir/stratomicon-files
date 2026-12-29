// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Active file-operation tracking, delayed indeterminate progress reveal, unique host `jobId`
 * allocation, and cooperative cancellation coordinator for `stratomicon-files`.
 */

import { createCodedError } from "../adapters/fs_adapter_outcome_helpers.js";
import { JOB_CANCELLED_ERROR_CODE } from "../domain/file_browser_constants.js";
import { stripControlCharacters } from "../domain/file_browser_path_security.js";

const CANCELLING_LABELS = Object.freeze({
    compress: "Cancelling compression...",
    copy: "Cancelling copy...",
    delete: "Cancelling deletion...",
    move: "Cancelling move...",
});
const MAX_DISPLAY_NAME_CHARS = 72;
const MAX_WINDOW_TOKEN_CHARS = 16;
const SAFE_JOB_TOKEN_PATTERN = /[^a-zA-Z0-9._:-]+/g;

export const OPERATION_REVEAL_DELAY_MS = 180;

/**
 * Creates a per-window tracker managing long-running copy, move, compress, and delete jobs,
 * delayed progress bar visibility, unique host `jobId` allocation, and cooperative cancellation.
 * @param {FileOperationTrackerOptions} options Tracker configuration.
 * @returns {FileOperationTracker}
 */
export function createFileOperationTracker(options) {
    const {
        activeOperations,
        adapter,
        lifecycleSignal,
        onChange = () => {},
        revealDelayMs = OPERATION_REVEAL_DELAY_MS,
        windowId = null,
    } = options;
    const delayMs = normalizeRevealDelayMs(revealDelayMs);
    const instancePrefix = buildInstanceJobPrefix(windowId);
    /** @type {Map<ActiveOperationRecord, FileOperationHandle>} */
    const handlesByRecord = new Map();
    let operationSeq = 0;
    let suppressNotifications = false;

    const notifyChange = () => {
        if (!suppressNotifications && !lifecycleSignal.aborted) {
            onChange();
        }
    };

    const cancelAll = (cancelOptions = {}) => {
        const clearList = Boolean(cancelOptions?.clearList) || lifecycleSignal.aborted;
        const snapshot = [...activeOperations];
        let cancelledAny = false;
        const hadEntries = snapshot.length > 0;
        const previousSuppress = suppressNotifications;
        suppressNotifications = true;
        try {
            for (const record of snapshot) {
                const handle = handlesByRecord.get(record);
                if (handle) {
                    if (handle.cancel()) {
                        cancelledAny = true;
                    }
                    if (clearList) {
                        handle.finish();
                    }
                } else {
                    clearRevealTimer(record);
                    record.cancelRequested = true;
                    if (clearList) {
                        record.finished = true;
                    }
                }
            }
            if (clearList && activeOperations.length > 0) {
                activeOperations.length = 0;
            }
        } finally {
            suppressNotifications = previousSuppress;
        }
        if ((cancelledAny || (clearList && hadEntries)) && !lifecycleSignal.aborted) {
            notifyChange();
        }
        return cancelledAny;
    };

    if (!lifecycleSignal.aborted && typeof lifecycleSignal.addEventListener === "function") {
        lifecycleSignal.addEventListener(
            "abort",
            () => {
                cancelAll({ clearList: true });
            },
            { once: true }
        );
    }

    /**
     * Starts tracking a new long-running file operation and schedules its delayed progress reveal.
     * @param {{ kind: FileOperationKind, label: string }} spec Operation descriptor.
     * @returns {FileOperationHandle}
     */
    const beginOperation = (spec) => {
        if (lifecycleSignal.aborted) {
            return createAbortedOperationHandle();
        }
        operationSeq += 1;
        const operationNumber = operationSeq;
        const operationId = `${instancePrefix}-${operationNumber}`;
        const safeLabel = sanitizeOperationLabel(spec?.label, spec?.kind);
        /** @type {ActiveOperationRecord} */
        const record = {
            cancelRequested: false,
            cancellingLabel: resolveCancellingLabel(spec?.kind),
            currentJobId: null,
            finished: false,
            id: operationId,
            kind: spec?.kind ?? "copy",
            label: safeLabel,
            revealTimerId: null,
            visible: delayMs <= 0,
        };
        /** @type {Set<string>} */
        const cancelledJobIds = new Set();
        let stepSeq = 0;

        /** @type {FileOperationHandle} */
        const handle = {
            allocateJobId() {
                if (record.finished || record.cancelRequested || lifecycleSignal.aborted) {
                    throw createCodedError("Operation cancelled.", JOB_CANCELLED_ERROR_CODE);
                }
                stepSeq += 1;
                const jobId = `sf-op-${operationId}-${stepSeq}`;
                record.currentJobId = jobId;
                return jobId;
            },
            cancel() {
                if (record.finished) {
                    return false;
                }
                const wasAlreadyCancelled = record.cancelRequested;
                record.cancelRequested = true;
                clearRevealTimer(record);
                if (!lifecycleSignal.aborted && !record.visible) {
                    record.visible = true;
                }
                const activeJobId = record.currentJobId;
                if (activeJobId !== null && !cancelledJobIds.has(activeJobId)) {
                    cancelledJobIds.add(activeJobId);
                    dispatchCancelJob(adapter, activeJobId);
                }
                if (!wasAlreadyCancelled && !lifecycleSignal.aborted) {
                    notifyChange();
                }
                return !wasAlreadyCancelled;
            },
            clearCurrentJobId(jobId) {
                if (record.currentJobId === jobId) {
                    record.currentJobId = null;
                }
            },
            finish() {
                if (record.finished) {
                    return;
                }
                record.finished = true;
                clearRevealTimer(record);
                record.currentJobId = null;
                handlesByRecord.delete(record);
                const index = activeOperations.indexOf(record);
                if (index >= 0) {
                    activeOperations.splice(index, 1);
                }
                notifyChange();
            },
            isCancelled() {
                return record.cancelRequested || lifecycleSignal.aborted;
            },
        };

        handlesByRecord.set(record, handle);
        activeOperations.push(record);
        if (delayMs > 0) {
            record.revealTimerId = setTimeout(() => {
                record.revealTimerId = null;
                if (!record.finished && !lifecycleSignal.aborted) {
                    record.visible = true;
                    notifyChange();
                }
            }, delayMs);
        } else {
            notifyChange();
        }
        return handle;
    };

    const cancelActive = () => {
        for (let index = activeOperations.length - 1; index >= 0; index -= 1) {
            const record = activeOperations[index];
            if (record && !record.finished && !record.cancelRequested) {
                const handle = handlesByRecord.get(record);
                if (handle) {
                    return handle.cancel();
                }
            }
        }
        return false;
    };

    const hasCancelable = () =>
        activeOperations.some((record) => Boolean(record) && !record.finished && !record.cancelRequested);

    return {
        beginOperation,
        cancelActive,
        cancelAll,
        hasCancelable,
    };
}

/**
 * Formats a concise, sanitized Sentence-case busy label for an active copy, move, compress, or delete job.
 * @param {FileOperationKind} kind Operation kind.
 * @param {ReadonlyArray<{ name?: string }>} entries Target entries.
 * @param {string | null} [archiveName] Target archive filename when `kind === "compress"`.
 * @returns {string}
 */
export function formatOperationLabel(kind, entries, archiveName = null) {
    if (kind === "compress") {
        const cleanArchive = sanitizeDisplaySegment(archiveName);
        return cleanArchive.length > 0 ? `Compressing "${cleanArchive}"...` : "Compressing selection...";
    }
    const verb = kind === "move" ? "Moving" : kind === "delete" ? "Deleting" : "Copying";
    const count = Array.isArray(entries) ? entries.length : 0;
    if (count === 1) {
        const cleanName = sanitizeDisplaySegment(entries[0]?.name);
        return cleanName.length > 0 ? `${verb} "${cleanName}"...` : `${verb} 1 item...`;
    }
    return count > 1 ? `${verb} ${count} items...` : `${verb} items...`;
}

/**
 * Returns true when `error` represents an expected cooperative host or adapter job cancellation.
 * @param {unknown} error Caught error value.
 * @returns {boolean}
 */
export function isJobCancelledError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const record = /** @type {{ code?: unknown, errorCode?: unknown }} */ (error);
    return record.code === JOB_CANCELLED_ERROR_CODE || record.errorCode === JOB_CANCELLED_ERROR_CODE;
}

/**
 * Resolves the single operation bar view model for currently visible active operations, or `null` when idle.
 * @param {ReadonlyArray<ActiveOperationRecord> | null | undefined} activeOperations Tracked window operations.
 * @returns {DisplayedOperationView | null}
 */
export function resolveDisplayedOperation(activeOperations) {
    if (!Array.isArray(activeOperations) || activeOperations.length === 0) {
        return null;
    }
    /** @type {Array<ActiveOperationRecord>} */
    const visible = [];
    for (const record of activeOperations) {
        if (record && !record.finished && record.visible) {
            visible.push(record);
        }
    }
    if (visible.length === 0) {
        return null;
    }
    /** @type {ActiveOperationRecord} */
    let chosen = visible[visible.length - 1];
    for (let index = visible.length - 1; index >= 0; index -= 1) {
        if (!visible[index].cancelRequested) {
            chosen = visible[index];
            break;
        }
    }
    const baseLabel = chosen.cancelRequested ? chosen.cancellingLabel : chosen.label;
    const label = visible.length > 1 ? `${baseLabel} (+${visible.length - 1} more)` : baseLabel;
    return {
        cancelRequested: chosen.cancelRequested,
        id: chosen.id,
        kind: chosen.kind,
        label,
        tone: chosen.cancelRequested ? "warn" : "accent",
    };
}

/**
 * Builds a bounded ASCII prefix unique to this tracker instance across sibling windows.
 * @param {string | null | undefined} windowId Optional window identifier.
 * @returns {string}
 */
function buildInstanceJobPrefix(windowId) {
    const rawWindow = typeof windowId === "string" ? windowId : "";
    const cleanedWindow = rawWindow
        .replace(SAFE_JOB_TOKEN_PATTERN, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, MAX_WINDOW_TOKEN_CHARS);
    const entropy = generateRandomHexToken();
    return cleanedWindow.length > 0 ? `${cleanedWindow}-${entropy}` : entropy;
}

/**
 * Clears any pending delayed-reveal timer stored on `record`.
 * @param {ActiveOperationRecord} record Active operation record.
 */
function clearRevealTimer(record) {
    if (record.revealTimerId !== null) {
        clearTimeout(record.revealTimerId);
        record.revealTimerId = null;
    }
}

/**
 * Returns an inert pre-cancelled operation handle when the window lifecycle has already aborted.
 * @returns {FileOperationHandle}
 */
function createAbortedOperationHandle() {
    return {
        allocateJobId() {
            throw createCodedError("Operation cancelled.", JOB_CANCELLED_ERROR_CODE);
        },
        cancel() {
            return false;
        },
        clearCurrentJobId() {},
        finish() {},
        isCancelled() {
            return true;
        },
    };
}

/**
 * Dispatches `adapter.cancelJob(jobId)` defensively without allowing synchronous throws or rejections to escape.
 * @param {Pick<import("../adapters/fs_adapter.js").ExplorerFsAdapter, "cancelJob">} adapter Active FS adapter.
 * @param {string} jobId Host job identifier.
 */
function dispatchCancelJob(adapter, jobId) {
    if (typeof adapter?.cancelJob !== "function") {
        return;
    }
    try {
        void Promise.resolve(adapter.cancelJob(jobId)).catch(() => {});
    } catch {
        // Ignore synchronous mock/adapter cancellation errors.
    }
}

/**
 * Generates an 8-character lowercase hexadecimal token using Web Crypto without `Math.random()`.
 * @returns {string}
 */
function generateRandomHexToken() {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.getRandomValues === "function") {
        const bytes = new Uint8Array(4);
        cryptoApi.getRandomValues(bytes);
        let hex = "";
        for (let index = 0; index < bytes.length; index += 1) {
            hex += bytes[index].toString(16).padStart(2, "0");
        }
        return hex;
    }
    return "00000000";
}

/**
 * Normalizes caller-provided `revealDelayMs` to a non-negative finite number.
 * @param {unknown} rawDelay Candidate reveal delay in milliseconds.
 * @returns {number}
 */
function normalizeRevealDelayMs(rawDelay) {
    if (typeof rawDelay === "number" && Number.isFinite(rawDelay) && rawDelay >= 0) {
        return Math.floor(rawDelay);
    }
    return OPERATION_REVEAL_DELAY_MS;
}

/**
 * Resolves the Sentence-case cancelling status text for `kind`.
 * @param {FileOperationKind | undefined} kind Operation kind.
 * @returns {string}
 */
function resolveCancellingLabel(kind) {
    if (kind && Object.hasOwn(CANCELLING_LABELS, kind)) {
        return CANCELLING_LABELS[kind];
    }
    return "Cancelling...";
}

/**
 * Sanitizes an untrusted filename or archive label segment for safe status display.
 * @param {unknown} rawSegment Raw entry or archive name.
 * @returns {string}
 */
function sanitizeDisplaySegment(rawSegment) {
    if (typeof rawSegment !== "string") {
        return "";
    }
    return stripControlCharacters(rawSegment, MAX_DISPLAY_NAME_CHARS).trim();
}

/**
 * Sanitizes an explicit operation label or falls back to a generic Sentence-case label.
 * @param {unknown} rawLabel Candidate operation label.
 * @param {FileOperationKind | undefined} kind Operation kind.
 * @returns {string}
 */
function sanitizeOperationLabel(rawLabel, kind) {
    if (typeof rawLabel === "string") {
        const cleaned = stripControlCharacters(rawLabel, MAX_DISPLAY_NAME_CHARS + 32).trim();
        if (cleaned.length > 0) {
            return cleaned;
        }
    }
    return formatOperationLabel(kind ?? "copy", []);
}

/** @typedef {"compress" | "copy" | "delete" | "move"} FileOperationKind */

/**
 * @typedef {{
 *   cancelRequested: boolean,
 *   cancellingLabel: string,
 *   currentJobId: string | null,
 *   finished: boolean,
 *   id: string,
 *   kind: FileOperationKind,
 *   label: string,
 *   revealTimerId: ReturnType<typeof setTimeout> | null,
 *   visible: boolean,
 * }} ActiveOperationRecord
 */

/**
 * @typedef {{
 *   cancelRequested: boolean,
 *   id: string,
 *   kind: FileOperationKind,
 *   label: string,
 *   tone: "accent" | "warn",
 * }} DisplayedOperationView
 */

/**
 * @typedef {{
 *   allocateJobId: () => string,
 *   cancel: () => boolean,
 *   clearCurrentJobId: (jobId: string) => void,
 *   finish: () => void,
 *   isCancelled: () => boolean,
 * }} FileOperationHandle
 */

/**
 * @typedef {{
 *   beginOperation: (spec: { kind: FileOperationKind, label: string }) => FileOperationHandle,
 *   cancelActive: () => boolean,
 *   cancelAll: (options?: { clearList?: boolean }) => boolean,
 *   hasCancelable: () => boolean,
 * }} FileOperationTracker
 */

/**
 * @typedef {{
 *   activeOperations: Array<ActiveOperationRecord>,
 *   adapter: Pick<import("../adapters/fs_adapter.js").ExplorerFsAdapter, "cancelJob">,
 *   lifecycleSignal: AbortSignal,
 *   onChange?: () => void,
 *   revealDelayMs?: number,
 *   windowId?: string | null,
 * }} FileOperationTrackerOptions
 */
