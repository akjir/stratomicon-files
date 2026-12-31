// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Compact failure-only Node.js test runner reporter.
 *
 * Emits a single pass summary line on success (eliminating passing TAP noise)
 * and prints line-numbered failing test locations, cleaned stack traces capped to 60 lines / 4 KiB,
 * compact cancelled test lists, and diagnostics on failure.
 */

import path from "node:path";

const INTERNAL_STACK_FRAME_RE = /^\s*at\s+.*(?:\(node:internal\/|node:internal\/)/;
const MAX_CANCELLED_LIST = 64;
const MAX_DIAGNOSTICS = 64;
const MAX_FAILURE_BYTES = 4096;
const MAX_FAILURE_LINES = 60;
const STACK_LINE_RE = /:(\d+):\d+\)?$/;

/**
 * Async generator reporter consumed by `node --test --test-reporter=./scripts/node-test-reporter.mjs`.
 * @param {AsyncIterable<{ data: any, type: string }>} source Node test event stream.
 */
export default async function* compactFailureReporter(source) {
    const startMs = Date.now();
    const seenFiles = new Set();
    /** @type {Array<{ detail: string, location: string, name: string }>} */
    const failures = [];
    /** @type {Array<{ location: string, name: string }>} */
    const cancelledItems = [];
    /** @type {string[]} */
    const diagnostics = [];
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let cancelled = 0;

    for await (const event of source) {
        const data = event?.data;
        if (data && typeof data.file === "string" && data.file.length > 0) {
            seenFiles.add(normalizeRelativeFile(data.file));
        }
        switch (event.type) {
            case "test:pass":
                if (data?.skip) {
                    skipped += 1;
                } else if (data?.details?.type !== "suite") {
                    passed += 1;
                }
                break;
            case "test:fail": {
                const failureType = data?.details?.error?.failureType;
                if (failureType === "subtestsFailed") {
                    break;
                }
                const relFile = normalizeRelativeFile(data?.file);
                const name = typeof data?.name === "string" ? data.name : "<unnamed>";
                if (failureType === "cancelledByParent") {
                    cancelled += 1;
                    if (cancelledItems.length < MAX_CANCELLED_LIST) {
                        const lineNumber = resolveLineNumber(data?.line, null, relFile);
                        cancelledItems.push({
                            location: formatLocation(relFile, lineNumber),
                            name,
                        });
                    }
                    break;
                }
                failed += 1;
                const rawError = data?.details?.error;
                const lineNumber = resolveLineNumber(data?.line, rawError, relFile);
                failures.push({
                    detail: formatFailureError(rawError, relFile),
                    location: formatLocation(relFile, lineNumber),
                    name,
                });
                break;
            }
            case "test:diagnostic":
                if (
                    diagnostics.length < MAX_DIAGNOSTICS
                    && typeof data?.message === "string"
                    && data.message.trim().length > 0
                ) {
                    diagnostics.push(data.message.trim());
                }
                break;
            case "test:stderr":
                if (typeof data?.message === "string" && data.message.trim().length > 0) {
                    yield data.message;
                }
                break;
            default:
                break;
        }
    }

    const hasFailure = failed > 0 || cancelled > 0;
    if (failures.length > 0) {
        for (const item of failures) {
            yield `FAIL ${item.location} :: ${item.name}\n${item.detail}\n\n`;
        }
    }
    if (cancelledItems.length > 0) {
        const lines = cancelledItems.map((item) => `  ${item.location} :: ${item.name}`);
        if (cancelled > cancelledItems.length) {
            lines.push(`  ... and ${cancelled - cancelledItems.length} more cancelled test(s)`);
        }
        yield `CANCELLED (${cancelled}):\n${lines.join("\n")}\n\n`;
    }
    if (hasFailure && diagnostics.length > 0) {
        yield `DIAGNOSTICS:\n${diagnostics.join("\n")}\n\n`;
    }

    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(2);
    const status = hasFailure ? "FAILED" : "PASSED";
    const extra = cancelled > 0 ? `, ${cancelled} cancelled` : "";
    yield `Node tests ${status}: ${passed} passed, ${failed} failed, ${skipped} skipped${extra} (${seenFiles.size} file(s), ${elapsedSec}s)\n`;
}

/**
 * Truncates failure detail to `MAX_FAILURE_LINES` lines and `MAX_FAILURE_BYTES` UTF-8 bytes.
 * @param {string} detail Cleaned failure trace text.
 * @param {string} relFile Workspace-relative failing test file path.
 * @returns {string}
 */
function capFailureDetail(detail, relFile) {
    const allLines = detail.split("\n");
    let truncated = false;
    let keptLines = allLines;

    if (keptLines.length > MAX_FAILURE_LINES) {
        keptLines = keptLines.slice(0, MAX_FAILURE_LINES);
        truncated = true;
    }

    let output = keptLines.join("\n");
    if (Buffer.byteLength(output, "utf8") > MAX_FAILURE_BYTES) {
        truncated = true;
        const limitedLines = [];
        let usedBytes = 0;
        for (const line of keptLines) {
            const separatorBytes = limitedLines.length > 0 ? 1 : 0;
            const lineBytes = Buffer.byteLength(line, "utf8");
            if (usedBytes + separatorBytes + lineBytes <= MAX_FAILURE_BYTES) {
                limitedLines.push(line);
                usedBytes += separatorBytes + lineBytes;
                continue;
            }
            const remaining = MAX_FAILURE_BYTES - usedBytes - separatorBytes;
            if (remaining > 0 && limitedLines.length === 0) {
                limitedLines.push(sliceUtf8Bytes(line, remaining));
            }
            break;
        }
        output = limitedLines.join("\n");
    }

    if (!truncated) {
        return output;
    }
    const rerunTarget = relFile.startsWith("<") ? "tests/" : relFile;
    return (
        `${output}\n... (truncated to ${MAX_FAILURE_LINES} lines / ${MAX_FAILURE_BYTES} bytes; `
        + `re-run directly with \`node --test --test-force-exit --test-timeout=60000 ${rerunTarget}\` for full trace)`
    );
}

/**
 * Extracts raw diagnostic text from a `node:test` failure payload, preserving thrown primitives.
 * @param {unknown} error Failure error payload.
 * @returns {string}
 */
function extractErrorText(error) {
    if (error === null || error === undefined || typeof error !== "object") {
        return safeStringify(error ?? "Unknown test error");
    }
    const record = /** @type {Record<string, unknown>} */ (error);
    if (Object.hasOwn(record, "cause") && record.cause !== undefined) {
        const causeValue = record.cause;
        if (causeValue === null || typeof causeValue !== "object") {
            return `Thrown value: ${safeStringify(causeValue)}`;
        }
        const causeObject = /** @type {Record<string, unknown>} */ (causeValue);
        if (typeof causeObject.stack === "string" && causeObject.stack.trim().length > 0) {
            return causeObject.stack.trim();
        }
        if (typeof causeObject.message === "string" && causeObject.message.trim().length > 0) {
            return causeObject.message.trim();
        }
        return safeStringify(causeObject);
    }
    if (typeof record.stack === "string" && record.stack.trim().length > 0) {
        return record.stack.trim();
    }
    if (typeof record.message === "string" && record.message.trim().length > 0) {
        return record.message.trim();
    }
    return safeStringify(record);
}

/**
 * Formats an error payload with `node:internal/` stack filtering and bounded output caps.
 * @param {unknown} error Failure error payload.
 * @param {string} relFile Workspace-relative failing test file path.
 * @returns {string}
 */
function formatFailureError(error, relFile) {
    const rawText = extractErrorText(error);
    const cleaned = stripInternalStackFrames(rawText);
    return capFailureDetail(cleaned, relFile);
}

/**
 * Formats `<file>:<line>` when a positive line number is available, otherwise `<file>`.
 * @param {string} relFile Workspace-relative test file path.
 * @param {number | null} lineNumber 1-based line number, or null.
 * @returns {string}
 */
function formatLocation(relFile, lineNumber) {
    return lineNumber !== null ? `${relFile}:${lineNumber}` : relFile;
}

/**
 * Normalizes a test file path to a forward-slash workspace-relative path.
 * @param {unknown} rawFile Raw file field from `node:test` event data.
 * @returns {string}
 */
function normalizeRelativeFile(rawFile) {
    if (typeof rawFile !== "string" || rawFile.length === 0) {
        return "<unknown>";
    }
    if (rawFile.startsWith("<")) {
        return rawFile;
    }
    return path.relative(process.cwd(), path.resolve(rawFile)).replace(/\\/g, "/");
}

/**
 * Resolves a 1-based failure line number from event metadata or stack frames referencing `relFile`.
 * @param {unknown} eventLine `data.line` from `node:test`.
 * @param {unknown} error Failure error payload.
 * @param {string} relFile Workspace-relative test file path.
 * @returns {number | null}
 */
function resolveLineNumber(eventLine, error, relFile) {
    if (typeof eventLine === "number" && Number.isSafeInteger(eventLine) && eventLine > 0) {
        return eventLine;
    }
    if (!error || typeof error !== "object" || relFile.startsWith("<")) {
        return null;
    }
    const text = extractErrorText(error);
    const baseName = path.posix.basename(relFile);
    for (const line of text.split("\n")) {
        if (!line.includes(relFile) && !line.includes(baseName)) {
            continue;
        }
        const match = STACK_LINE_RE.exec(line.trim());
        if (match) {
            const parsed = Number.parseInt(match[1], 10);
            if (Number.isSafeInteger(parsed) && parsed > 0) {
                return parsed;
            }
        }
    }
    return null;
}

/**
 * Safely stringifies an arbitrary thrown value, including null-prototype and cyclic objects.
 * @param {unknown} value Thrown value or error payload.
 * @returns {string}
 */
function safeStringify(value) {
    try {
        return String(value);
    } catch {
        try {
            return JSON.stringify(value) ?? "[object null-prototype]";
        } catch {
            return "[object null-prototype]";
        }
    }
}

/**
 * Truncates a string to at most `maxBytes` UTF-8 bytes without splitting surrogate pairs.
 * @param {string} text Source string.
 * @param {number} maxBytes Byte limit.
 * @returns {string}
 */
function sliceUtf8Bytes(text, maxBytes) {
    const buffer = Buffer.from(text, "utf8");
    if (buffer.length <= maxBytes) {
        return text;
    }
    return buffer.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD+$/, "");
}

/**
 * Removes noisy `node:internal/` stack frames while keeping test and plugin frames intact.
 * @param {string} trace Raw error or stack trace text.
 * @returns {string}
 */
function stripInternalStackFrames(trace) {
    const lines = trace.split("\n");
    const filtered = lines.filter((line) => !INTERNAL_STACK_FRAME_RE.test(line));
    const joined = filtered.join("\n").trim();
    return joined.length > 0 ? joined : trace.trim();
}
