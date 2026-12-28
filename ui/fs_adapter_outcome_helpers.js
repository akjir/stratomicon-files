// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared batch-outcome classification, coded error construction, and canonical transfer
 * error-code normalization for `stratomicon-files` filesystem adapters.
 */

const CONFLICT_ERROR_CODES = Object.freeze(
    new Set(["already_exists", "folder_already_exists", "system_fs_conflict", "target_path_exists"])
);

/**
 * Appends `outcome` to `outcomes` and classifies it into `succeeded`, `skipped`, or `failed`.
 * @param {SystemFsBatchOutcome} outcome Normalized batch outcome item.
 * @param {Array<SystemFsBatchOutcome>} outcomes Master outcomes list.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
export function appendBatchOutcome(outcome, outcomes, succeeded, skipped, failed) {
    outcomes.push(outcome);
    classifyBatchOutcome(outcome, succeeded, skipped, failed);
}

/**
 * Converts a caught per-entry transfer error into a structured `SystemFsBatchOutcome` failure item.
 * @param {unknown} sourcePath Source entry path.
 * @param {unknown} error Caught exception.
 * @param {string | null} [destinationPath] Optional destination path captured before failure.
 * @returns {SystemFsBatchOutcome}
 */
export function buildErrorBatchOutcome(sourcePath, error, destinationPath = null) {
    return {
        destinationPath,
        errorCode: extractTransferErrorCode(error),
        sourcePath: typeof sourcePath === "string" ? sourcePath : "",
        status: "error",
    };
}

/**
 * Routes a normalized batch outcome into `succeeded`, `skipped`, or `failed`.
 * @param {SystemFsBatchOutcome} outcome Batch outcome item.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
export function classifyBatchOutcome(outcome, succeeded, skipped, failed) {
    if (outcome.status === "ok") {
        succeeded.push(outcome);
    } else if (outcome.status === "skipped") {
        skipped.push(outcome);
    } else {
        failed.push(outcome);
    }
}

/**
 * Creates a standard `Error` instance annotated with a structured `code` string.
 * @param {string} message Human-readable error message.
 * @param {string} code Structured error code.
 * @returns {Error & { code: string }}
 */
export function createCodedError(message, code) {
    return Object.assign(new Error(message), { code });
}

/**
 * Extracts and normalizes a structured transfer error code from an unknown thrown value.
 * @param {unknown} error Caught exception.
 * @returns {string}
 */
export function extractTransferErrorCode(error) {
    if (error && typeof error === "object") {
        const record = /** @type {{ code?: unknown, errorCode?: unknown }} */ (error);
        if (typeof record.code === "string" && record.code.trim().length > 0) {
            return normalizeTransferErrorCode(record.code);
        }
        if (typeof record.errorCode === "string" && record.errorCode.trim().length > 0) {
            return normalizeTransferErrorCode(record.errorCode);
        }
    }
    return "operation_failed";
}

/**
 * Maps host/adapter conflict error codes (`already_exists`, `target_path_exists`,
 * `folder_already_exists`, `system_fs_conflict`) to canonical `"system_fs_conflict"`.
 * @param {unknown} rawCode Raw error code token.
 * @param {string} [fallback] Default code returned for missing or empty tokens.
 * @returns {string}
 */
export function normalizeTransferErrorCode(rawCode, fallback = "operation_failed") {
    if (typeof rawCode !== "string") {
        return fallback;
    }
    const trimmed = rawCode.trim();
    if (trimmed.length === 0) {
        return fallback;
    }
    return CONFLICT_ERROR_CODES.has(trimmed.toLowerCase()) ? "system_fs_conflict" : trimmed;
}
