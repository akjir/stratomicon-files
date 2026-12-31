// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Shared batch-outcome classification, coded error construction, job/policy sanitization,
 * and canonical transfer error-code normalization for `stratomicon-files` filesystem adapters.
 */

import {
    CONFLICT_ERROR_CODES,
    JOB_CANCELLED_ERROR_CODE,
    MAX_JOB_ID_LENGTH,
} from "../domain/file_browser_constants.js";
import { stripControlCharacters } from "../domain/file_browser_path_security.js";

const FAIL_CLOSED_ERROR_CODES = Object.freeze(new Set(["permission_denied", "plugin_disabled"]));
const VALID_CONFLICT_POLICIES = Object.freeze(new Set(["fail", "overwrite", "rename", "skip"]));

export { JOB_CANCELLED_ERROR_CODE };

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
 * Returns true when `error` carries a host access or lifecycle error code (`permission_denied`
 * or `plugin_disabled`) that must fail closed rather than falling back or being swallowed.
 * @param {unknown} error Caught exception.
 * @returns {boolean}
 */
export function isFailClosedHostError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const record = /** @type {{ code?: unknown, errorCode?: unknown }} */ (error);
    const rawCode =
        typeof record.code === "string" && record.code.trim().length > 0
            ? record.code.trim().toLowerCase()
            : typeof record.errorCode === "string" && record.errorCode.trim().length > 0
              ? record.errorCode.trim().toLowerCase()
              : "";
    return rawCode.length > 0 && FAIL_CLOSED_ERROR_CODES.has(rawCode);
}

/**
 * Normalizes an optional conflict policy token into `"fail"`, `"overwrite"`, `"rename"`, or `"skip"`.
 * Returns `fallback` (default `"fail"`) when `rawPolicy` is absent or unrecognized.
 * @param {unknown} rawPolicy Raw conflict policy token.
 * @param {"fail" | "overwrite" | "rename" | "skip" | null} [fallback] Default returned when unrecognized.
 * @returns {"fail" | "overwrite" | "rename" | "skip" | null}
 */
export function normalizeConflictPolicy(rawPolicy, fallback = "fail") {
    if (typeof rawPolicy === "string" && VALID_CONFLICT_POLICIES.has(rawPolicy)) {
        return /** @type {"fail" | "overwrite" | "rename" | "skip"} */ (rawPolicy);
    }
    return fallback;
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

/**
 * Sanitizes an optional host or vault job identifier into a bounded, control-free string (`""` when invalid).
 * @param {unknown} rawJobId Candidate job ID.
 * @returns {string}
 */
export function sanitizeJobId(rawJobId) {
    if (typeof rawJobId !== "string" || rawJobId.length === 0) {
        return "";
    }
    return stripControlCharacters(rawJobId, MAX_JOB_ID_LENGTH).trim();
}

/**
 * Routes a normalized batch outcome into `succeeded`, `skipped`, or `failed`.
 * @param {SystemFsBatchOutcome} outcome Batch outcome item.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
function classifyBatchOutcome(outcome, succeeded, skipped, failed) {
    if (outcome.status === "ok") {
        succeeded.push(outcome);
    } else if (outcome.status === "skipped") {
        skipped.push(outcome);
    } else {
        failed.push(outcome);
    }
}
