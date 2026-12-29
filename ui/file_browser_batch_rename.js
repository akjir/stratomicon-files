// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure zero-DOM batch multi-file rename planner, collision/cycle/depth-aware scheduler,
 * rollback-safe executor on top of `adapter.renameEntry`, and atomic Undo/Redo builder
 * for `stratomicon-files`.
 */

import {
    extractBasename,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    joinDirectoryPath,
    normalizePathCompareKey,
    WINDOWS_DRIVE_PATTERN,
} from "./file_browser_paths.js";

const DRIVE_ROOT_PATTERN = /^[A-Za-z]:[\\/]?$/;
const INTEGER_PATTERN = /^-?\d+$/;
const MAX_INTEGER_INPUT_CHARS = 16;
const MAX_TEMP_ATTEMPTS = 64;
const PATTERN_TOKENS = Object.freeze(["{name}", "{n}", "{ext}", "{parent}"]);

export const BATCH_RENAME_MODES = Object.freeze({
    AFFIX: "affix",
    PATTERN: "pattern",
    REPLACE: "replace",
});
export const CASE_TRANSFORMS = Object.freeze({
    KEEP: "keep",
    LOWER: "lower",
    UPPER: "upper",
});
export const MAX_BATCH_RENAME_ENTRIES = 2000;
export const MAX_NUMBER_DIGITS = 8;
export const MAX_NUMBER_START = 999_999;
export const MAX_NUMBER_STEP = 10_000;
export const MAX_SPEC_TEXT_CHARS = 512;
export const NUMBER_PLACEMENTS = Object.freeze({
    NONE: "none",
    PREFIX: "prefix",
    SUFFIX: "suffix",
});

/**
 * Computes the complete batch rename preview, per-entry validation, collision diagnostics,
 * and conflict-free execution step schedule for `entries` under `rawSpec`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Ordered selected entries.
 * @param {Partial<BatchRenameSpec> | null | undefined} rawSpec User rename parameters.
 * @param {BatchRenamePlanOptions} [options] Filesystem mode, case sensitivity, and existing siblings.
 * @returns {BatchRenamePlan}
 */
export function computeBatchRenamePlan(entries, rawSpec, options = {}) {
    const pathMode = options.mode === "vault" ? "vault" : "system";
    const separator = options.separator === "\\" ? "\\" : "/";
    const caseInsensitive =
        typeof options.caseInsensitive === "boolean"
            ? options.caseInsensitive
            : pathMode === "vault" || separator === "\\";
    const specCheck = normalizeAndValidateSpec(rawSpec);
    const spec = specCheck.spec;

    if (!Array.isArray(entries) || entries.length === 0) {
        return {
            canExecute: false,
            changedCount: 0,
            errorCount: 0,
            items: [],
            steps: [],
            summaryError: null,
            unchangedCount: 0,
        };
    }

    if (entries.length > MAX_BATCH_RENAME_ENTRIES) {
        return {
            canExecute: false,
            changedCount: 0,
            errorCount: 1,
            items: [],
            steps: [],
            summaryError: `Cannot batch rename more than ${MAX_BATCH_RENAME_ENTRIES} items at once.`,
            unchangedCount: 0,
        };
    }

    if (specCheck.textOverflowError !== null) {
        return {
            canExecute: false,
            changedCount: 0,
            errorCount: 1,
            items: [],
            steps: [],
            summaryError: specCheck.textOverflowError,
            unchangedCount: 0,
        };
    }

    const siblingsByParent =
        options.alreadyNormalizedSiblings === true && options.existingSiblingsByParent instanceof Map
            ? /** @type {Map<string, Set<string>>} */ (options.existingSiblingsByParent)
            : normalizeSiblingsIndex(options.existingSiblingsByParent, pathMode, caseInsensitive);

    /** @type {Array<BatchRenamePreviewItem>} */
    const items = [];
    /** @type {Map<string, Map<string, Array<BatchRenamePreviewItem>>>} */
    const targetsByParent = new Map();
    /** @type {Map<string, Set<string>>} */
    const selectedSourcesByParent = new Map();
    /** @type {Set<string>} */
    const seenEntryKeys = new Set();

    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        const rawParentDir = getParentPath(entry.path, pathMode);
        const parentDir = rawParentDir ?? "";
        const parentKey = normalizePathCompareKey(parentDir, pathMode);
        const entryKey = normalizePathCompareKey(entry.path, pathMode);
        const isDuplicateSource = seenEntryKeys.has(entryKey);
        seenEntryKeys.add(entryKey);
        const newName = computeTargetName(entry, index, parentDir, spec);
        const newPath =
            rawParentDir !== null && newName.length > 0
                ? joinDirectoryPath(parentDir, newName, pathMode, separator)
                : "";
        const error = isDuplicateSource
            ? "Duplicate entry in selection."
            : validateEntryTarget(entry, rawParentDir, newName, newPath, pathMode);
        /** @type {BatchRenamePreviewItem} */
        const item = {
            entry,
            error,
            newName,
            newPath,
            originalName: entry.name,
            parentDir,
            status: error !== null ? "error" : newName === entry.name ? "unchanged" : "changed",
        };
        items.push(item);

        let sourceSet = selectedSourcesByParent.get(parentKey);
        if (!sourceSet) {
            sourceSet = new Set();
            selectedSourcesByParent.set(parentKey, sourceSet);
        }
        sourceSet.add(toCompareKey(entry.name, caseInsensitive));

        if (error === null) {
            let bucketByTarget = targetsByParent.get(parentKey);
            if (!bucketByTarget) {
                bucketByTarget = new Map();
                targetsByParent.set(parentKey, bucketByTarget);
            }
            const targetKey = toCompareKey(newName, caseInsensitive);
            let bucket = bucketByTarget.get(targetKey);
            if (!bucket) {
                bucket = [];
                bucketByTarget.set(targetKey, bucket);
            }
            bucket.push(item);
        }
    }

    applyCollisionErrors(items, targetsByParent, selectedSourcesByParent, siblingsByParent, pathMode, caseInsensitive);

    let changedCount = 0;
    let errorCount = 0;
    let unchangedCount = 0;
    for (const item of items) {
        if (item.status === "error") {
            errorCount += 1;
        } else if (item.status === "changed") {
            changedCount += 1;
        } else {
            unchangedCount += 1;
        }
    }

    if (specCheck.error !== null || errorCount > 0 || changedCount === 0) {
        return {
            canExecute: false,
            changedCount,
            errorCount,
            items,
            steps: [],
            summaryError: specCheck.error ?? (errorCount > 0 ? formatErrorSummary(errorCount) : null),
            unchangedCount,
        };
    }

    const schedule = buildExecutionSteps(items, {
        caseInsensitive,
        pathMode,
        selectedSourcesByParent,
        separator,
        siblingsByParent,
        tempTokenGenerator: options.tempTokenGenerator,
    });
    if (schedule.error !== null) {
        return {
            canExecute: false,
            changedCount,
            errorCount: errorCount + 1,
            items,
            steps: [],
            summaryError: schedule.error,
            unchangedCount,
        };
    }

    return {
        canExecute: true,
        changedCount,
        errorCount: 0,
        items,
        steps: schedule.steps,
        summaryError: null,
        unchangedCount,
    };
}

/**
 * Builds an atomic Undo/Redo history record that replays executed rename steps in exact reverse
 * order on Undo and exact forward order on Redo, attempting rollback on mid-replay errors.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ReadonlyArray<BatchRenameExecutedStep>} executedSteps Completed rename steps.
 * @param {number} changedCount Count of user-visible renamed entries.
 * @param {() => boolean} [shouldContinue] Optional abort/epoch guard.
 * @returns {{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }}
 */
export function createBatchRenameUndoAction(adapter, executedSteps, changedCount, shouldContinue) {
    const label = `rename ${changedCount} item${changedCount === 1 ? "" : "s"}`;
    const checkContinue = typeof shouldContinue === "function" ? shouldContinue : () => true;

    return {
        label,
        redo: async () => {
            /** @type {Array<BatchRenameExecutedStep>} */
            const applied = [];
            try {
                for (const step of executedSteps) {
                    if (!checkContinue()) {
                        return;
                    }
                    const updated = await adapter.renameEntry(
                        { ...step.entry, name: step.fromName, path: step.fromPath },
                        step.toName
                    );
                    applied.push({ ...step, toPath: updated?.path || step.toPath });
                }
            } catch (error) {
                await rollbackExecutedSteps(adapter, applied, checkContinue);
                throw error;
            }
        },
        undo: async () => {
            /** @type {Array<BatchRenameExecutedStep>} */
            const reverted = [];
            try {
                for (let index = executedSteps.length - 1; index >= 0; index -= 1) {
                    if (!checkContinue()) {
                        return;
                    }
                    const step = executedSteps[index];
                    const updated = await adapter.renameEntry(
                        { ...step.entry, name: step.toName, path: step.toPath },
                        step.fromName
                    );
                    reverted.push({ ...step, fromPath: updated?.path || step.fromPath });
                }
            } catch (error) {
                for (let index = reverted.length - 1; index >= 0; index -= 1) {
                    if (!checkContinue()) {
                        break;
                    }
                    const step = reverted[index];
                    try {
                        await adapter.renameEntry(
                            { ...step.entry, name: step.fromName, path: step.fromPath },
                            step.toName
                        );
                    } catch {
                        // Best-effort restore after undo failure.
                    }
                }
                throw error;
            }
        },
    };
}

/**
 * Returns a fresh default batch rename specification (`Pattern` mode, `{name}-{n}`, keeping extensions).
 * @returns {BatchRenameSpec}
 */
export function createDefaultBatchRenameSpec() {
    return {
        caseTransform: CASE_TRANSFORMS.KEEP,
        digits: 2,
        findText: "",
        keepExtension: true,
        matchCase: false,
        mode: BATCH_RENAME_MODES.PATTERN,
        numberPlacement: NUMBER_PLACEMENTS.NONE,
        numberSeparator: "-",
        pattern: "{name}-{n}",
        prefix: "",
        replaceAll: true,
        replaceText: "",
        start: 1,
        step: 1,
        suffix: "",
    };
}

/**
 * Executes planned batch rename steps sequentially via `adapter.renameEntry`, rolling back all
 * completed steps in reverse order if any step fails.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ReadonlyArray<BatchRenameStep>} steps Scheduled rename steps.
 * @param {{ shouldContinue?: () => boolean }} [options] Execution guards.
 * @returns {Promise<BatchRenameExecutionResult>}
 */
export async function executeBatchRenameSteps(adapter, steps, options = {}) {
    const checkContinue = typeof options.shouldContinue === "function" ? options.shouldContinue : () => true;
    /** @type {Array<BatchRenameExecutedStep>} */
    const completedSteps = [];
    /** @type {Map<string, string>} */
    const remappedTempPaths = new Map();

    for (const step of steps) {
        if (!checkContinue()) {
            return {
                aborted: true,
                completedSteps,
                error: null,
                ok: false,
                rollbackFailedCount: 0,
                rolledBackCount: 0,
            };
        }
        const effectiveFromPath = remappedTempPaths.get(step.fromPath) ?? step.fromPath;
        try {
            const updated = await adapter.renameEntry(
                { ...step.entry, name: step.fromName, path: effectiveFromPath },
                step.toName
            );
            const actualToPath = updated?.path || step.toPath;
            if (step.isTempHop && actualToPath !== step.toPath) {
                remappedTempPaths.set(step.toPath, actualToPath);
            }
            completedSteps.push({
                entry: step.entry,
                fromName: step.fromName,
                fromPath: effectiveFromPath,
                isTempHop: step.isTempHop,
                parentDir: step.parentDir,
                toName: step.toName,
                toPath: actualToPath,
            });
        } catch (error) {
            const rollback = await rollbackExecutedSteps(adapter, completedSteps, checkContinue);
            return {
                aborted: false,
                completedSteps,
                error,
                ok: false,
                rollbackFailedCount: rollback.failedCount,
                rolledBackCount: rollback.revertedCount,
            };
        }
    }

    return {
        aborted: false,
        completedSteps,
        error: null,
        ok: true,
        rollbackFailedCount: 0,
        rolledBackCount: 0,
    };
}

/**
 * Returns the shared parent directory when every changed item shares one parent, or `null` across multiple parents.
 * @param {ReadonlyArray<BatchRenamePreviewItem>} items Planned preview items.
 * @param {"system" | "vault"} pathMode Active path mode.
 * @returns {string | null}
 */
export function resolveCommonParentDir(items, pathMode) {
    /** @type {string | null} */
    let sharedDir = null;
    /** @type {string | null} */
    let sharedKey = null;
    for (const item of items) {
        if (item.status !== "changed") {
            continue;
        }
        const key = normalizePathCompareKey(item.parentDir, pathMode);
        if (sharedKey === null) {
            sharedKey = key;
            sharedDir = item.parentDir;
        } else if (sharedKey !== key) {
            return null;
        }
    }
    return sharedDir;
}

/**
 * Allocates a collision-free temporary sibling name for breaking a rename cycle within `parentDir`,
 * preserving `.nom` extension parity in Vault mode and checking segment/Vault path limits.
 * @param {BatchRenamePreviewItem} head Cycle head item.
 * @param {string} token Random hex token.
 * @param {number} cycleIndex Monotonic cycle index.
 * @param {Set<string>} occupiedKeys Occupied sibling keys in `parentDir`.
 * @param {"system" | "vault"} pathMode Path mode.
 * @param {"/" | "\\"} separator Platform separator.
 * @param {boolean} caseInsensitive Whether sibling comparison folds case.
 * @returns {{ name: string, path: string } | null}
 */
function allocateCycleTempName(head, token, cycleIndex, occupiedKeys, pathMode, separator, caseInsensitive) {
    const needsNomSuffix = pathMode === "vault" && !head.entry.isDir && hasNomExtension(head.originalName);
    const suffix = needsNomSuffix ? ".nom" : "";
    const prefixes = [`sf-r-${token}-${cycleIndex}`, `r${cycleIndex}`];

    for (const basePrefix of prefixes) {
        for (let attempt = 0; attempt < MAX_TEMP_ATTEMPTS; attempt += 1) {
            const candidate = attempt === 0 ? `${basePrefix}${suffix}` : `${basePrefix}-${attempt}${suffix}`;
            const candidateKey = toCompareKey(candidate, caseInsensitive);
            if (occupiedKeys.has(candidateKey) || !isSafeSingleSegment(candidate)) {
                continue;
            }
            const candidatePath = joinDirectoryPath(head.parentDir, candidate, pathMode, separator);
            if (pathMode === "vault" ? !isSafeVaultRelativePath(candidatePath) : !isSafeSystemPath(candidatePath)) {
                continue;
            }
            occupiedKeys.add(candidateKey);
            return { name: candidate, path: candidatePath };
        }
    }
    return null;
}

function applyCaseTransform(text, caseTransform) {
    if (caseTransform === CASE_TRANSFORMS.LOWER) {
        return text.toLowerCase();
    }
    if (caseTransform === CASE_TRANSFORMS.UPPER) {
        return text.toUpperCase();
    }
    return text;
}

function applyCollisionErrors(items, targetsByParent, selectedSourcesByParent, siblingsByParent, pathMode, caseInsensitive) {
    for (const bucketByTarget of targetsByParent.values()) {
        for (const collidingItems of bucketByTarget.values()) {
            if (collidingItems.length > 1) {
                for (const item of collidingItems) {
                    item.error = "Duplicate target name in batch.";
                    item.status = "error";
                }
            }
        }
    }

    for (const item of items) {
        if (item.status !== "changed") {
            continue;
        }
        const parentKey = normalizePathCompareKey(item.parentDir, pathMode);
        const existingSiblings = siblingsByParent.get(parentKey);
        if (!existingSiblings || existingSiblings.size === 0) {
            continue;
        }
        const targetKey = toCompareKey(item.newName, caseInsensitive);
        const selectedSources = selectedSourcesByParent.get(parentKey);
        if (existingSiblings.has(targetKey) && !selectedSources?.has(targetKey)) {
            item.error = "A file or folder with this name already exists.";
            item.status = "error";
        }
    }
}

/**
 * Schedules changed items across parent directories deepest-first, peeling chains in `O(n)`
 * and breaking disjoint cycles with collision-free temporary sibling hops.
 * @param {ReadonlyArray<BatchRenamePreviewItem>} items Validated preview items.
 * @param {{
 *   caseInsensitive: boolean,
 *   pathMode: "system" | "vault",
 *   selectedSourcesByParent: Map<string, Set<string>>,
 *   separator: "/" | "\\",
 *   siblingsByParent: Map<string, Set<string>>,
 *   tempTokenGenerator?: () => string,
 * }} options Scheduler context.
 * @returns {{ error: string | null, steps: Array<BatchRenameStep> }}
 */
function buildExecutionSteps(items, options) {
    const { caseInsensitive, pathMode, selectedSourcesByParent, separator, siblingsByParent, tempTokenGenerator } = options;
    /** @type {Map<string, { depth: number, items: Array<BatchRenamePreviewItem>, order: number, parentDir: string, parentKey: string }>} */
    const groupsByParent = new Map();
    let groupOrder = 0;

    for (const item of items) {
        if (item.status !== "changed") {
            continue;
        }
        const parentKey = normalizePathCompareKey(item.parentDir, pathMode);
        let group = groupsByParent.get(parentKey);
        if (!group) {
            group = {
                depth: computePathDepth(item.parentDir, pathMode),
                items: [],
                order: groupOrder,
                parentDir: item.parentDir,
                parentKey,
            };
            groupOrder += 1;
            groupsByParent.set(parentKey, group);
        }
        group.items.push(item);
    }

    const sortedGroups = [...groupsByParent.values()].sort(
        (left, right) => right.depth - left.depth || left.order - right.order
    );

    /** @type {Array<BatchRenameStep>} */
    const allSteps = [];
    const token = createTempToken(tempTokenGenerator);
    let cycleCounter = 0;

    for (const group of sortedGroups) {
        /** @type {Set<string> | null} */
        let occupiedKeys = null;
        const getOccupiedKeys = () => {
            if (occupiedKeys === null) {
                occupiedKeys = new Set(siblingsByParent.get(group.parentKey) ?? []);
                for (const sourceKey of selectedSourcesByParent.get(group.parentKey) ?? []) {
                    occupiedKeys.add(sourceKey);
                }
                for (const item of group.items) {
                    occupiedKeys.add(toCompareKey(item.newName, caseInsensitive));
                }
            }
            return occupiedKeys;
        };

        const scheduled = scheduleDirectoryGroup(group.items, {
            caseInsensitive,
            getOccupiedKeys,
            nextCycleIndex: () => {
                const current = cycleCounter;
                cycleCounter += 1;
                return current;
            },
            pathMode,
            separator,
            token,
        });
        if (scheduled.error !== null) {
            return { error: scheduled.error, steps: [] };
        }
        allSteps.push(...scheduled.steps);
    }

    return { error: null, steps: allSteps };
}

function computePathDepth(parentDir, pathMode) {
    if (typeof parentDir !== "string" || parentDir.length === 0) {
        return 0;
    }
    if (pathMode === "vault") {
        return parentDir.split("/").filter(Boolean).length;
    }
    if (parentDir === "/" || DRIVE_ROOT_PATTERN.test(parentDir)) {
        return 0;
    }
    const stripped = WINDOWS_DRIVE_PATTERN.test(parentDir) ? parentDir.slice(2) : parentDir;
    return stripped.split(/[\\/]/).filter(Boolean).length;
}

function computeTargetName(entry, index, parentDir, spec) {
    const { extension, stem } = splitEntryName(entry);
    const counter = String(spec.start + index * spec.step).padStart(spec.digits, "0");
    const parentName = resolveParentTokenName(parentDir);

    if (spec.mode === BATCH_RENAME_MODES.PATTERN) {
        const rendered = replacePatternTokens(spec.pattern, {
            ext: extension,
            n: counter,
            name: stem,
            parent: parentName,
        });
        const transformed = applyCaseTransform(rendered.text, spec.caseTransform);
        return spec.keepExtension && !entry.isDir && extension.length > 0 && !rendered.usedExt
            ? `${transformed}.${extension}`
            : transformed;
    }

    const baseText = spec.keepExtension && !entry.isDir ? stem : entry.name;
    let combined = baseText;
    if (spec.mode === BATCH_RENAME_MODES.AFFIX) {
        combined = `${spec.prefix}${baseText}${spec.suffix}`;
        if (spec.numberPlacement === NUMBER_PLACEMENTS.PREFIX) {
            combined = `${counter}${spec.numberSeparator}${combined}`;
        } else if (spec.numberPlacement === NUMBER_PLACEMENTS.SUFFIX) {
            combined = `${combined}${spec.numberSeparator}${counter}`;
        }
    } else {
        combined = replaceLiteralText(baseText, spec.findText, spec.replaceText, spec.matchCase, spec.replaceAll);
    }
    const transformed = applyCaseTransform(combined, spec.caseTransform);
    return spec.keepExtension && !entry.isDir && extension.length > 0
        ? `${transformed}.${extension}`
        : transformed;
}

function createTempToken(customGenerator) {
    if (typeof customGenerator === "function") {
        const raw = String(customGenerator()).replace(/[^a-zA-Z0-9]/g, "").slice(0, 12);
        if (raw.length > 0) {
            return raw.toLowerCase();
        }
    }
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
        const bytes = new Uint8Array(4);
        cryptoApi.getRandomValues(bytes);
        let hex = "";
        for (const value of bytes) {
            hex += value.toString(16).padStart(2, "0");
        }
        return hex;
    }
    return Date.now().toString(16).slice(-8);
}

function formatErrorSummary(errorCount) {
    return errorCount === 1
        ? "1 item has an invalid or colliding name."
        : `${errorCount} items have invalid or colliding names.`;
}

function hasNomExtension(fileName) {
    return fileName.length > 4 && fileName.toLowerCase().endsWith(".nom");
}

function normalizeAndValidateSpec(rawSpec) {
    const defaults = createDefaultBatchRenameSpec();
    const input = rawSpec && typeof rawSpec === "object" ? rawSpec : {};
    const mode =
        input.mode === BATCH_RENAME_MODES.AFFIX || input.mode === BATCH_RENAME_MODES.REPLACE
            ? input.mode
            : BATCH_RENAME_MODES.PATTERN;
    const caseTransform =
        input.caseTransform === CASE_TRANSFORMS.LOWER || input.caseTransform === CASE_TRANSFORMS.UPPER
            ? input.caseTransform
            : CASE_TRANSFORMS.KEEP;
    const numberPlacement =
        input.numberPlacement === NUMBER_PLACEMENTS.PREFIX || input.numberPlacement === NUMBER_PLACEMENTS.SUFFIX
            ? input.numberPlacement
            : NUMBER_PLACEMENTS.NONE;

    const startCheck = parseBoundedInteger(input.start, defaults.start, 0, MAX_NUMBER_START, "Start");
    const stepCheck = parseBoundedInteger(input.step, defaults.step, 1, MAX_NUMBER_STEP, "Step");
    const digitsCheck = parseBoundedInteger(input.digits, defaults.digits, 1, MAX_NUMBER_DIGITS, "Digits");
    const needsNumbering =
        mode === BATCH_RENAME_MODES.PATTERN ||
        (mode === BATCH_RENAME_MODES.AFFIX && numberPlacement !== NUMBER_PLACEMENTS.NONE);

    const findText = typeof input.findText === "string" ? input.findText : defaults.findText;
    const numberSeparator =
        typeof input.numberSeparator === "string" ? input.numberSeparator : defaults.numberSeparator;
    const pattern = typeof input.pattern === "string" ? input.pattern : defaults.pattern;
    const prefix = typeof input.prefix === "string" ? input.prefix : defaults.prefix;
    const replaceText = typeof input.replaceText === "string" ? input.replaceText : defaults.replaceText;
    const suffix = typeof input.suffix === "string" ? input.suffix : defaults.suffix;

    const textInputs = [findText, numberSeparator, pattern, prefix, replaceText, suffix];
    const textOverflowError = textInputs.some((value) => value.length > MAX_SPEC_TEXT_CHARS)
        ? `Input text cannot exceed ${MAX_SPEC_TEXT_CHARS} characters.`
        : null;

    return {
        error: needsNumbering ? (startCheck.error ?? stepCheck.error ?? digitsCheck.error) : null,
        spec: {
            caseTransform,
            digits: digitsCheck.value,
            findText,
            keepExtension: typeof input.keepExtension === "boolean" ? input.keepExtension : defaults.keepExtension,
            matchCase: typeof input.matchCase === "boolean" ? input.matchCase : defaults.matchCase,
            mode,
            numberPlacement,
            numberSeparator,
            pattern,
            prefix,
            replaceAll: typeof input.replaceAll === "boolean" ? input.replaceAll : defaults.replaceAll,
            replaceText,
            start: startCheck.value,
            step: stepCheck.value,
            suffix,
        },
        textOverflowError,
    };
}

function normalizeSiblingsIndex(rawMap, pathMode, caseInsensitive) {
    /** @type {Map<string, Set<string>>} */
    const normalized = new Map();
    if (!(rawMap instanceof Map)) {
        return normalized;
    }
    for (const [parentDir, names] of rawMap.entries()) {
        const parentKey = normalizePathCompareKey(parentDir, pathMode);
        let bucket = normalized.get(parentKey);
        if (!bucket) {
            bucket = new Set();
            normalized.set(parentKey, bucket);
        }
        if (names && typeof names[Symbol.iterator] === "function") {
            for (const name of names) {
                if (typeof name === "string" && name.length > 0) {
                    bucket.add(toCompareKey(name, caseInsensitive));
                }
            }
        }
    }
    return normalized;
}

function parseBoundedInteger(rawValue, fallback, min, max, label) {
    if (rawValue === undefined) {
        return { error: null, value: fallback };
    }
    let parsed = Number.NaN;
    if (typeof rawValue === "number") {
        parsed = rawValue;
    } else if (typeof rawValue === "string") {
        const trimmed = rawValue.trim();
        if (trimmed.length > 0 && trimmed.length <= MAX_INTEGER_INPUT_CHARS && INTEGER_PATTERN.test(trimmed)) {
            parsed = Number.parseInt(trimmed, 10);
        }
    }
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        return { error: `${label} must be an integer from ${min} to ${max}.`, value: fallback };
    }
    return { error: null, value: parsed };
}

/**
 * Replaces literal occurrences of `findText` with `replaceText` without compiling user RegExp (`P-NO-REDOS`),
 * preserving Unicode code-point boundaries during case-insensitive matching.
 * @param {string} source Source text.
 * @param {string} findText Literal search text.
 * @param {string} replaceText Literal replacement text.
 * @param {boolean} matchCase Whether matching is case-sensitive.
 * @param {boolean} replaceAll Whether to replace every match or only the first match.
 * @returns {string}
 */
function replaceLiteralText(source, findText, replaceText, matchCase, replaceAll) {
    if (findText.length === 0 || source.length === 0) {
        return source;
    }
    if (matchCase) {
        if (replaceAll) {
            return source.split(findText).join(replaceText);
        }
        const matchIndex = source.indexOf(findText);
        return matchIndex < 0
            ? source
            : `${source.slice(0, matchIndex)}${replaceText}${source.slice(matchIndex + findText.length)}`;
    }

    const lowerFind = findText.toLowerCase();
    /** @type {Array<string>} */
    const lowerParts = [];
    /** @type {Array<number>} */
    const origStarts = [];
    /** @type {Array<number>} */
    const origEnds = [];
    for (let index = 0; index < source.length; ) {
        const codePoint = source.codePointAt(index) ?? 0;
        const charLen = codePoint > 0xffff ? 2 : 1;
        const folded = source.slice(index, index + charLen).toLowerCase();
        lowerParts.push(folded);
        for (let unit = 0; unit < folded.length; unit += 1) {
            origStarts.push(index);
            origEnds.push(index + charLen);
        }
        index += charLen;
    }
    const lowerSource = lowerParts.join("");
    let searchFrom = 0;
    let sourceCursor = 0;
    let result = "";
    let replacedAny = false;

    while (searchFrom <= lowerSource.length - lowerFind.length) {
        const matchPos = lowerSource.indexOf(lowerFind, searchFrom);
        if (matchPos < 0) {
            break;
        }
        const matchEnd = matchPos + lowerFind.length;
        const alignedStart = matchPos === 0 || origStarts[matchPos] !== origStarts[matchPos - 1];
        const alignedEnd = matchEnd === lowerSource.length || origStarts[matchEnd] !== origStarts[matchEnd - 1];
        if (!alignedStart || !alignedEnd) {
            searchFrom = matchPos + 1;
            continue;
        }
        result += `${source.slice(sourceCursor, origStarts[matchPos])}${replaceText}`;
        sourceCursor = origEnds[matchEnd - 1];
        searchFrom = matchEnd;
        replacedAny = true;
        if (!replaceAll) {
            break;
        }
    }

    return replacedAny ? `${result}${source.slice(sourceCursor)}` : source;
}

/**
 * Performs single-pass left-to-right token substitution for `{name}`, `{n}`, `{ext}`, and `{parent}`
 * so literal braces inside filenames are never double-expanded.
 * @param {string} template Pattern template string.
 * @param {{ ext: string, n: string, name: string, parent: string }} values Token values.
 * @returns {{ text: string, usedExt: boolean }}
 */
function replacePatternTokens(template, values) {
    let result = "";
    let usedExt = false;

    for (let index = 0; index < template.length; ) {
        if (template[index] === "{") {
            let matchedToken = null;
            for (const token of PATTERN_TOKENS) {
                if (template.startsWith(token, index)) {
                    matchedToken = token;
                    break;
                }
            }
            if (matchedToken !== null) {
                if (matchedToken === "{name}") {
                    result += values.name;
                } else if (matchedToken === "{n}") {
                    result += values.n;
                } else if (matchedToken === "{ext}") {
                    result += values.ext;
                    usedExt = true;
                } else if (matchedToken === "{parent}") {
                    result += values.parent;
                }
                index += matchedToken.length;
                continue;
            }
        }
        result += template[index];
        index += 1;
    }

    return { text: result, usedExt };
}

function resolveParentTokenName(parentDir) {
    if (typeof parentDir !== "string" || parentDir.length === 0 || parentDir === "/" || DRIVE_ROOT_PATTERN.test(parentDir)) {
        return "";
    }
    const base = extractBasename(parentDir);
    return base === "/" || DRIVE_ROOT_PATTERN.test(base) ? "" : base;
}

async function rollbackExecutedSteps(adapter, completedSteps, shouldContinue) {
    let failedCount = 0;
    let revertedCount = 0;
    for (let index = completedSteps.length - 1; index >= 0; index -= 1) {
        if (!shouldContinue()) {
            failedCount += index + 1;
            break;
        }
        const step = completedSteps[index];
        try {
            await adapter.renameEntry(
                { ...step.entry, name: step.toName, path: step.toPath },
                step.fromName
            );
            revertedCount += 1;
        } catch {
            failedCount += 1;
        }
    }
    return { failedCount, revertedCount };
}

/**
 * Schedules all changed entries within one parent directory in `O(n)` using sink-first chain peeling
 * and temporary-hop cycle breaking.
 * @param {ReadonlyArray<BatchRenamePreviewItem>} groupItems Changed items sharing one `parentDir`.
 * @param {{
 *   caseInsensitive: boolean,
 *   getOccupiedKeys: () => Set<string>,
 *   nextCycleIndex: () => number,
 *   pathMode: "system" | "vault",
 *   separator: "/" | "\\",
 *   token: string,
 * }} options Group scheduling context.
 * @returns {{ error: string | null, steps: Array<BatchRenameStep> }}
 */
function scheduleDirectoryGroup(groupItems, options) {
    const { caseInsensitive, getOccupiedKeys, nextCycleIndex, pathMode, separator, token } = options;
    /** @type {Array<BatchRenameStep>} */
    const steps = [];
    /** @type {Map<string, BatchRenamePreviewItem>} */
    const remaining = new Map();
    /** @type {Map<string, BatchRenamePreviewItem>} */
    const incomingByTargetKey = new Map();

    for (const item of groupItems) {
        const sourceKey = toCompareKey(item.originalName, caseInsensitive);
        const targetKey = toCompareKey(item.newName, caseInsensitive);
        if (sourceKey === targetKey) {
            steps.push(toRenameStep(item, item.originalName, item.entry.path, item.newName, item.newPath, false));
            continue;
        }
        remaining.set(sourceKey, item);
        incomingByTargetKey.set(targetKey, item);
    }

    /** @type {Array<BatchRenamePreviewItem>} */
    const sinks = [];
    for (const item of remaining.values()) {
        if (!remaining.has(toCompareKey(item.newName, caseInsensitive))) {
            sinks.push(item);
        }
    }
    for (const sink of sinks) {
        /** @type {BatchRenamePreviewItem | undefined} */
        let current = sink;
        while (current) {
            const currentSourceKey = toCompareKey(current.originalName, caseInsensitive);
            if (!remaining.has(currentSourceKey)) {
                break;
            }
            steps.push(
                toRenameStep(current, current.originalName, current.entry.path, current.newName, current.newPath, false)
            );
            remaining.delete(currentSourceKey);
            current = incomingByTargetKey.get(currentSourceKey);
        }
    }

    while (remaining.size > 0) {
        const head = remaining.values().next().value;
        if (!head) {
            break;
        }
        const headSourceKey = toCompareKey(head.originalName, caseInsensitive);
        const tempTarget = allocateCycleTempName(
            head,
            token,
            nextCycleIndex(),
            getOccupiedKeys(),
            pathMode,
            separator,
            caseInsensitive
        );
        if (tempTarget === null) {
            return { error: "Cannot resolve circular rename within path length limits.", steps: [] };
        }

        steps.push(toRenameStep(head, head.originalName, head.entry.path, tempTarget.name, tempTarget.path, true));
        remaining.delete(headSourceKey);

        let current = incomingByTargetKey.get(headSourceKey);
        while (current) {
            const currentSourceKey = toCompareKey(current.originalName, caseInsensitive);
            if (currentSourceKey === headSourceKey || !remaining.has(currentSourceKey)) {
                break;
            }
            steps.push(
                toRenameStep(current, current.originalName, current.entry.path, current.newName, current.newPath, false)
            );
            remaining.delete(currentSourceKey);
            current = incomingByTargetKey.get(currentSourceKey);
        }

        steps.push(toRenameStep(head, tempTarget.name, tempTarget.path, head.newName, head.newPath, false));
    }

    return { error: null, steps };
}

function splitEntryName(entry) {
    const name = entry.name;
    if (entry.isDir) {
        return { extension: "", stem: name };
    }
    const dotIndex = name.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === name.length - 1) {
        return { extension: "", stem: name };
    }
    return { extension: name.slice(dotIndex + 1), stem: name.slice(0, dotIndex) };
}

function toCompareKey(name, caseInsensitive) {
    return caseInsensitive ? name.toLowerCase() : name;
}

function toRenameStep(item, fromName, fromPath, toName, toPath, isTempHop) {
    return {
        entry: item.entry,
        fromName,
        fromPath,
        isTempHop,
        parentDir: item.parentDir,
        toName,
        toPath,
    };
}

function validateEntryTarget(entry, rawParentDir, newName, newPath, pathMode) {
    if (entry.trashId !== null && entry.trashId !== undefined) {
        return "Cannot rename items in Trash.";
    }
    if (rawParentDir === null) {
        return "Cannot rename a root folder.";
    }
    if (newName.length === 0) {
        return "Name cannot be empty.";
    }
    if (!isSafeSingleSegment(newName)) {
        return "Name contains invalid characters or exceeds 255 bytes.";
    }
    if (pathMode === "vault") {
        if (!isSafeVaultRelativePath(newPath)) {
            return "Path exceeds Vault limits or uses a restricted name.";
        }
        if (!entry.isDir && hasNomExtension(entry.name) !== hasNomExtension(newName)) {
            return "Cannot change .nom file extension in Vault mode.";
        }
    } else if (!isSafeSystemPath(newPath)) {
        return "Path exceeds system path length limits.";
    }
    return null;
}

/**
 * @typedef {{
 *   caseTransform: "keep" | "lower" | "upper",
 *   digits: number,
 *   findText: string,
 *   keepExtension: boolean,
 *   matchCase: boolean,
 *   mode: "affix" | "pattern" | "replace",
 *   numberPlacement: "none" | "prefix" | "suffix",
 *   numberSeparator: string,
 *   pattern: string,
 *   prefix: string,
 *   replaceAll: boolean,
 *   replaceText: string,
 *   start: number,
 *   step: number,
 *   suffix: string,
 * }} BatchRenameSpec
 */

/**
 * @typedef {{
 *   alreadyNormalizedSiblings?: boolean,
 *   caseInsensitive?: boolean,
 *   existingSiblingsByParent?: ReadonlyMap<string, Iterable<string>> | null,
 *   mode?: "system" | "vault",
 *   separator?: "/" | "\\",
 *   tempTokenGenerator?: () => string,
 * }} BatchRenamePlanOptions
 */

/**
 * @typedef {{
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   error: string | null,
 *   newName: string,
 *   newPath: string,
 *   originalName: string,
 *   parentDir: string,
 *   status: "changed" | "error" | "unchanged",
 * }} BatchRenamePreviewItem
 */

/**
 * @typedef {{
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   fromName: string,
 *   fromPath: string,
 *   isTempHop: boolean,
 *   parentDir: string,
 *   toName: string,
 *   toPath: string,
 * }} BatchRenameStep
 */

/**
 * @typedef {BatchRenameStep} BatchRenameExecutedStep
 */

/**
 * @typedef {{
 *   canExecute: boolean,
 *   changedCount: number,
 *   errorCount: number,
 *   items: Array<BatchRenamePreviewItem>,
 *   steps: Array<BatchRenameStep>,
 *   summaryError: string | null,
 *   unchangedCount: number,
 * }} BatchRenamePlan
 */

/**
 * @typedef {{
 *   aborted: boolean,
 *   completedSteps: Array<BatchRenameExecutedStep>,
 *   error: unknown,
 *   ok: boolean,
 *   rollbackFailedCount: number,
 *   rolledBackCount: number,
 * }} BatchRenameExecutionResult
 */
