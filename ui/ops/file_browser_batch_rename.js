// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure zero-DOM batch multi-file rename planner coordinator, collision/cycle/depth-aware
 * scheduler, rollback-safe executor on top of `adapter.renameEntry`, and atomic Undo/Redo
 * builder for `stratomicon-files`.
 */

import { MAX_BATCH_RENAME_ENTRIES } from "../domain/file_browser_constants.js";
import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    WINDOWS_DRIVE_PATTERN,
} from "../domain/file_browser_path_security.js";
import {
    getParentPath,
    joinDirectoryPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import {
    applyCollisionErrors,
    computeTargetName,
    formatErrorSummary,
    hasNomExtension,
    normalizeAndValidateSpec,
    normalizeSiblingsIndex,
    resolveParentTokenName,
    toCompareKey,
    validateEntryTarget,
} from "./file_browser_batch_rename_plan.js";

const DRIVE_ROOT_PATTERN = /^[A-Za-z]:[\\/]?$/;
const MAX_TEMP_ATTEMPTS = 64;

/**
 * Computes the complete batch rename preview, per-entry validation, collision diagnostics,
 * and conflict-free execution step schedule for `entries` under `rawSpec`.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Ordered selected entries.
 * @param {Partial<import("./file_browser_batch_rename_plan.js").BatchRenameSpec> | null | undefined} rawSpec User rename parameters.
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
    /** @type {Map<string, { parentKey: string, parentName: string }>} */
    const parentInfoByDir = new Map();
    /** @type {Map<string, Map<string, Array<BatchRenamePreviewItem>>>} */
    const targetsByParent = new Map();
    /** @type {Map<string, Set<string>>} */
    const selectedSourcesByParent = new Map();
    /** @type {Map<string, Map<string, Array<BatchRenamePreviewItem>>>} */
    const sourceItemsByParent = new Map();
    /** @type {Set<string>} */
    const seenEntryKeys = new Set();

    const getParentInfo = (parentDir) => {
        let info = parentInfoByDir.get(parentDir);
        if (!info) {
            info = {
                parentKey: normalizePathCompareKey(parentDir, pathMode),
                parentName: resolveParentTokenName(parentDir),
            };
            parentInfoByDir.set(parentDir, info);
        }
        return info;
    };

    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        const rawParentDir = getParentPath(entry.path, pathMode);
        const parentDir = rawParentDir ?? "";
        const { parentKey, parentName } = getParentInfo(parentDir);
        const entryKey = normalizePathCompareKey(entry.path, pathMode);
        const isDuplicateSource = seenEntryKeys.has(entryKey);
        seenEntryKeys.add(entryKey);
        const newName = computeTargetName(entry, index, parentDir, spec, parentName);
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

        const sourceKey = toCompareKey(entry.name, caseInsensitive);
        let sourceSet = selectedSourcesByParent.get(parentKey);
        if (!sourceSet) {
            sourceSet = new Set();
            selectedSourcesByParent.set(parentKey, sourceSet);
        }
        sourceSet.add(sourceKey);

        if (caseInsensitive && !isDuplicateSource) {
            let bucketBySource = sourceItemsByParent.get(parentKey);
            if (!bucketBySource) {
                bucketBySource = new Map();
                sourceItemsByParent.set(parentKey, bucketBySource);
            }
            let sourceBucket = bucketBySource.get(sourceKey);
            if (!sourceBucket) {
                sourceBucket = [];
                bucketBySource.set(sourceKey, sourceBucket);
            }
            sourceBucket.push(item);
        }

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

    if (caseInsensitive) {
        applyCaseFoldedSourceCollisionErrors(sourceItemsByParent);
    }

    applyCollisionErrors(
        items,
        targetsByParent,
        selectedSourcesByParent,
        siblingsByParent,
        pathMode,
        caseInsensitive,
        parentInfoByDir
    );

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
        parentInfoByDir,
        pathMode,
        selectedSourcesByParent,
        separator,
        siblingsByParent,
        tempTokenGenerator: options.tempTokenGenerator,
    });
    if (schedule.error !== null || schedule.steps.length < changedCount) {
        return {
            canExecute: false,
            changedCount,
            errorCount: errorCount + 1,
            items,
            steps: [],
            summaryError: schedule.error ?? "Cannot schedule all selected items safely.",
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
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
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
 * Executes planned batch rename steps sequentially via `adapter.renameEntry`, rolling back all
 * completed steps in reverse order if any step fails.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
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

/**
 * Marks distinct source entries under the same parent whose names collide under case-insensitive
 * matching so scheduling never silently drops one entry.
 * @param {Map<string, Map<string, Array<BatchRenamePreviewItem>>>} sourceItemsByParent Source buckets per parent key.
 */
function applyCaseFoldedSourceCollisionErrors(sourceItemsByParent) {
    for (const bucketBySource of sourceItemsByParent.values()) {
        for (const collidingItems of bucketBySource.values()) {
            if (collidingItems.length > 1) {
                for (const item of collidingItems) {
                    if (item.error === null) {
                        item.error = "Source names collide under case-insensitive matching.";
                        item.status = "error";
                    }
                }
            }
        }
    }
}

/**
 * Schedules changed items across parent directories deepest-first, peeling chains in `O(n)`
 * and breaking disjoint cycles with collision-free temporary sibling hops.
 * @param {ReadonlyArray<BatchRenamePreviewItem>} items Validated preview items.
 * @param {{
 *   caseInsensitive: boolean,
 *   parentInfoByDir: ReadonlyMap<string, { parentKey: string, parentName: string }>,
 *   pathMode: "system" | "vault",
 *   selectedSourcesByParent: Map<string, Set<string>>,
 *   separator: "/" | "\\",
 *   siblingsByParent: Map<string, Set<string>>,
 *   tempTokenGenerator?: () => string,
 * }} options Scheduler context.
 * @returns {{ error: string | null, steps: Array<BatchRenameStep> }}
 */
function buildExecutionSteps(items, options) {
    const {
        caseInsensitive,
        parentInfoByDir,
        pathMode,
        selectedSourcesByParent,
        separator,
        siblingsByParent,
        tempTokenGenerator,
    } = options;
    /** @type {Map<string, { depth: number, items: Array<BatchRenamePreviewItem>, order: number, parentDir: string, parentKey: string }>} */
    const groupsByParent = new Map();
    let groupOrder = 0;

    for (const item of items) {
        if (item.status !== "changed") {
            continue;
        }
        const parentKey =
            parentInfoByDir.get(item.parentDir)?.parentKey ??
            normalizePathCompareKey(item.parentDir, pathMode);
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
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry,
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
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry,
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
