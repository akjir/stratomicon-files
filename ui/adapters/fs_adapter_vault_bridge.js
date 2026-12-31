// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Desktop System-FS to Stratomicon Vault integrity bridge.
 * Routes in-vault moves/copies and vault-to-external moves through `context.files` when available
 * so Stratomicon's SQLite index and Vault Workspace (`app-docs`) stay synchronized immediately.
 */

import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
} from "../domain/file_browser_path_security.js";
import {
    buildUniqueCopyName,
    extractBasename,
    joinDirectoryPath,
    normalizePathCompareKey,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
} from "../domain/file_browser_paths.js";
import {
    appendBatchOutcome,
    buildErrorBatchOutcome,
    createCodedError,
    isFailClosedHostError,
    JOB_CANCELLED_ERROR_CODE,
    normalizeConflictPolicy,
} from "./fs_adapter_outcome_helpers.js";
import { normalizeTransferOutcomes, sanitizeTransferOptions } from "./fs_adapter_system_codec.js";

const MAX_BRIDGE_VAULT_COPY_BYTES = 32 * 1024 * 1024;
const MAX_RENAME_PROBE_ATTEMPTS = 64;

/**
 * Attempts to execute a desktop `copy` or `move` transfer with Stratomicon Vault index integrity.
 * Returns `null` when the transfer does not touch the active vault or `context.files` is unavailable.
 * @param {VaultBridgeParams} params Transfer bridge inputs.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult | null>}
 */
export async function tryRunSystemVaultBridgedTransfer(params) {
    const { entries, filesApi, isCancelled, mode, options, separator, shell, systemFs, targetDir } = params;
    if (!filesApi || entries.length === 0) {
        return null;
    }
    const vaultPath = await resolveActiveVaultPath(shell);
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
    }
    if (!vaultPath) {
        return null;
    }
    const targetVaultDir = resolveVaultDirRelativePathFromSystemPath(targetDir, vaultPath);
    if (targetVaultDir !== null) {
        return runInVaultTargetTransfer({
            entries,
            filesApi,
            isCancelled,
            mode,
            options,
            separator,
            systemFs,
            targetDir,
            targetVaultDir,
            vaultPath,
        });
    }
    if (mode !== "move") {
        return null;
    }
    return runVaultToExternalMove({
        entries,
        filesApi,
        isCancelled,
        options,
        separator,
        systemFs,
        targetDir,
        vaultPath,
    });
}

/**
 * Records a newly created or discovered sibling entry inside `siblingIndex`.
 * @param {TargetSiblingIndex} siblingIndex Mutable target sibling index.
 * @param {TargetSiblingRecord} record Sibling metadata record.
 */
function addSiblingRecord(siblingIndex, record) {
    siblingIndex.existingByExact.set(record.name, record);
    const lowerName = record.name.toLowerCase();
    siblingIndex.existingByLower.set(lowerName, record);
    siblingIndex.siblingNames.add(lowerName);
}

/**
 * Appends `JOB_CANCELLED_ERROR_CODE` outcomes for every path in `sourcePaths`.
 * @param {ReadonlyArray<string>} sourcePaths Unprocessed entry source paths.
 * @param {Array<SystemFsBatchOutcome>} outcomes Master outcomes list.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
function appendCancelledOutcomes(sourcePaths, outcomes, succeeded, skipped, failed) {
    for (const sourcePath of sourcePaths) {
        appendBatchOutcome(
            {
                destinationPath: null,
                errorCode: JOB_CANCELLED_ERROR_CODE,
                sourcePath,
                status: "error",
            },
            outcomes,
            succeeded,
            skipped,
            failed
        );
    }
}

/**
 * Appends `capability_unavailable` error outcomes for fallback entries whose host RPC is absent.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Unhandled fallback entries.
 * @param {Array<SystemFsBatchOutcome>} outcomes Master outcomes list.
 * @param {Array<SystemFsBatchOutcome>} succeeded Succeeded bucket.
 * @param {Array<SystemFsBatchOutcome>} skipped Skipped bucket.
 * @param {Array<SystemFsBatchOutcome>} failed Failed bucket.
 */
function appendCapabilityUnavailableOutcomes(entries, outcomes, succeeded, skipped, failed) {
    for (const entry of entries) {
        appendBatchOutcome(
            {
                destinationPath: null,
                errorCode: "capability_unavailable",
                sourcePath: entry.path,
                status: "error",
            },
            outcomes,
            succeeded,
            skipped,
            failed
        );
    }
}

/**
 * Compares two vault-relative paths honoring Windows case-folding vs POSIX case-sensitivity.
 * @param {string} left First relative path.
 * @param {string} right Second relative path.
 * @param {boolean} caseInsensitive True when `separator === "\\"`.
 * @returns {boolean}
 */
function areRelPathsEqual(left, right, caseInsensitive) {
    return caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Deletes an existing in-vault destination entry via `context.files` before an `"overwrite"` transfer.
 * @param {{ isDir: boolean, path: string }} existing Existing destination metadata.
 * @param {string} vaultPath Active vault root path.
 * @param {Readonly<PluginFilesApi>} filesApi Plugin files API.
 */
async function deleteVaultDestination(existing, vaultPath, filesApi) {
    const existingRel = resolveVaultRelativePathFromSystemPath(existing.path, vaultPath);
    if (!existingRel) {
        throw createCodedError("Cannot overwrite target outside vault.", "operation_failed");
    }
    if (existing.isDir) {
        if (typeof filesApi.deleteFolder !== "function") {
            throw createCodedError("Folder overwrite is unavailable.", "capability_unavailable");
        }
        await filesApi.deleteFolder(existingRel, { recursive: true });
        return;
    }
    if (typeof filesApi.deleteVaultFile !== "function") {
        throw createCodedError("File overwrite is unavailable.", "capability_unavailable");
    }
    await filesApi.deleteVaultFile(existingRel);
}

/**
 * Executes a single in-vault file/folder move or copy via `context.files` with platform-aware
 * collision resolution, pre-delete destination/source validation, and clean oversized fallback.
 * @param {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi>,
 *   mode: "copy" | "move",
 *   separator: "/" | "\\",
 *   siblingIndex: TargetSiblingIndex,
 *   sourceRel: string,
 *   systemFs: Readonly<SystemFsHostApi>,
 *   targetDir: string,
 *   targetVaultDir: string,
 *   vaultPath: string,
 * }} args Operation inputs.
 * @returns {Promise<{ fallback?: boolean, outcome?: SystemFsBatchOutcome }>}
 */
async function executeInVaultSingleEntry(args) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        mode,
        separator,
        siblingIndex,
        sourceRel,
        systemFs,
        targetDir,
        targetVaultDir,
        vaultPath,
    } = args;
    const caseInsensitive = separator === "\\";
    const baseName =
        typeof entry.name === "string" && entry.name.length > 0 ? entry.name : extractBasename(sourceRel);
    if (!isSafeSingleSegment(baseName)) {
        return {
            outcome: { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" },
        };
    }
    if (entry.isDir && isBridgeSelfTarget(sourceRel, targetVaultDir, caseInsensitive)) {
        return {
            outcome: { destinationPath: null, errorCode: "self_target", sourcePath: entry.path, status: "error" },
        };
    }

    const directDestRel = joinDirectoryPath(targetVaultDir, baseName, "vault");
    const isSameRel = areRelPathsEqual(directDestRel, sourceRel, caseInsensitive);
    const directSystemPath =
        resolveSystemPathFromVaultRelativePath(directDestRel, vaultPath, separator) ??
        joinDirectoryPath(targetDir, baseName, "system", separator);
    let existing = findSiblingRecord(siblingIndex, baseName, caseInsensitive);
    if (existing === null && siblingIndex.incomplete) {
        const probed = await probeTargetEntry(systemFs, directSystemPath, baseName);
        if (probed !== null) {
            addSiblingRecord(siblingIndex, probed);
            existing = probed;
        } else if (isSameRel && typeof systemFs.statPath !== "function") {
            const selfRecord = {
                isDir: Boolean(entry.isDir),
                name: baseName,
                path: directSystemPath,
            };
            addSiblingRecord(siblingIndex, selfRecord);
            existing = selfRecord;
        }
    }
    const isSamePath =
        existing !== null &&
        normalizePathCompareKey(existing.path, "system") === normalizePathCompareKey(entry.path, "system");
    let targetName = baseName;

    if (mode === "move" && (isSamePath || isSameRel)) {
        if (!isSafeVaultRelativePath(directDestRel)) {
            return {
                outcome: {
                    destinationPath: null,
                    errorCode: "invalid_path",
                    sourcePath: entry.path,
                    status: "error",
                },
            };
        }
        return { outcome: { destinationPath: directSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" } };
    }
    if (conflictPolicy === "overwrite" && (isSamePath || isSameRel)) {
        if (!isSafeVaultRelativePath(directDestRel)) {
            return {
                outcome: {
                    destinationPath: null,
                    errorCode: "invalid_path",
                    sourcePath: entry.path,
                    status: "error",
                },
            };
        }
        return { outcome: { destinationPath: entry.path, errorCode: null, sourcePath: entry.path, status: "ok" } };
    }

    let needsOverwriteDelete = false;
    if (existing !== null) {
        if (conflictPolicy === "skip") {
            return { outcome: { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" } };
        }
        if (conflictPolicy === "fail") {
            return {
                outcome: {
                    destinationPath: null,
                    errorCode: "system_fs_conflict",
                    sourcePath: entry.path,
                    status: "error",
                },
            };
        }
        if (conflictPolicy === "rename") {
            const uniqueName = await resolveUniqueBridgeTargetName({
                baseName,
                separator,
                siblingIndex,
                systemFs,
                targetDir,
                targetVaultDir,
                vaultPath,
            });
            if (uniqueName === null) {
                return {
                    outcome: {
                        destinationPath: null,
                        errorCode: "system_fs_conflict",
                        sourcePath: entry.path,
                        status: "error",
                    },
                };
            }
            targetName = uniqueName;
        } else if (conflictPolicy === "overwrite") {
            needsOverwriteDelete = true;
        }
    }

    const destRel = joinDirectoryPath(targetVaultDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destRel)) {
        return {
            outcome: { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" },
        };
    }
    const destSystemPath =
        resolveSystemPathFromVaultRelativePath(destRel, vaultPath, separator) ??
        joinDirectoryPath(targetDir, targetName, "system", separator);
    if (mode === "move" && areRelPathsEqual(destRel, sourceRel, caseInsensitive)) {
        return { outcome: { destinationPath: destSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" } };
    }

    const isNomSource = Boolean(entry.isNom) || sourceRel.toLowerCase().endsWith(".nom");
    if (mode === "copy" && !entry.isDir) {
        if (isNomSource !== destRel.toLowerCase().endsWith(".nom")) {
            return {
                outcome: { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" },
            };
        }
        if (!isNomSource && isOversizedNonNomCopy(entry.sizeBytes)) {
            return { fallback: true };
        }
    }

    const needsSourceStat = needsOverwriteDelete || (mode === "copy" && !entry.isDir && !isNomSource);
    if (needsSourceStat) {
        const sourceStat = await probeSourceEntryStat(systemFs, entry.path);
        if (sourceStat === null) {
            if (needsOverwriteDelete) {
                return {
                    outcome: {
                        destinationPath: null,
                        errorCode: "not_found",
                        sourcePath: entry.path,
                        status: "error",
                    },
                };
            }
        } else if (sourceStat !== undefined) {
            if (sourceStat.isSymlink) {
                return { fallback: true };
            }
            if (mode === "copy" && !sourceStat.isDir && !isNomSource && isOversizedNonNomCopy(sourceStat.sizeBytes)) {
                return { fallback: true };
            }
            if (needsOverwriteDelete && Boolean(sourceStat.isDir) !== Boolean(entry.isDir)) {
                return { fallback: true };
            }
        }
    }

    if (needsOverwriteDelete && existing !== null) {
        await deleteVaultDestination(existing, vaultPath, filesApi);
        removeSiblingRecord(siblingIndex, existing);
    }

    if (mode === "copy") {
        if (entry.isDir) {
            await filesApi.copyFolder?.(sourceRel, destRel);
        } else {
            await filesApi.copyVaultFile?.(sourceRel, destRel);
        }
    } else if (entry.isDir) {
        await filesApi.moveFolder?.(sourceRel, destRel);
    } else {
        await filesApi.moveVaultFile(sourceRel, destRel);
    }
    addSiblingRecord(siblingIndex, {
        isDir: entry.isDir,
        name: targetName,
        path: destSystemPath,
    });
    return { outcome: { destinationPath: destSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" } };
}

/**
 * Looks up a direct sibling record in `siblingIndex` using exact matching on POSIX and
 * case-insensitive fallback only on Windows.
 * @param {TargetSiblingIndex} siblingIndex Target directory sibling index.
 * @param {string} baseName Candidate filename.
 * @param {boolean} caseInsensitive True when `separator === "\\"`.
 * @returns {TargetSiblingRecord | null}
 */
function findSiblingRecord(siblingIndex, baseName, caseInsensitive) {
    const exact = siblingIndex.existingByExact.get(baseName);
    if (exact) {
        return exact;
    }
    return caseInsensitive ? siblingIndex.existingByLower.get(baseName.toLowerCase()) ?? null : null;
}

/**
 * Returns true when `targetVaultDir` equals `sourceRel` or sits inside it under platform case rules.
 * @param {string} sourceRel Source directory vault-relative path.
 * @param {string} targetVaultDir Target directory vault-relative path.
 * @param {boolean} caseInsensitive True when `separator === "\\"`.
 * @returns {boolean}
 */
function isBridgeSelfTarget(sourceRel, targetVaultDir, caseInsensitive) {
    if (caseInsensitive) {
        const lowerSource = sourceRel.toLowerCase();
        const lowerTarget = targetVaultDir.toLowerCase();
        return lowerTarget === lowerSource || lowerTarget.startsWith(`${lowerSource}/`);
    }
    return targetVaultDir === sourceRel || targetVaultDir.startsWith(`${sourceRel}/`);
}

/**
 * Returns true when `sizeBytes` exceeds Stratomicon's 32 MiB `copyVaultFile` binary limit.
 * @param {unknown} sizeBytes Candidate byte count.
 * @returns {boolean}
 */
function isOversizedNonNomCopy(sizeBytes) {
    return typeof sizeBytes === "number" && Number.isFinite(sizeBytes) && sizeBytes > MAX_BRIDGE_VAULT_COPY_BYTES;
}

/**
 * Builds exact-name and lower-name sibling lookup maps for `targetDir` via `systemFs.listDirectory`,
 * rethrowing fail-closed host errors (`permission_denied`, `plugin_disabled`) and flagging
 * `incomplete: true` when listing is unavailable or truncated so callers probe via `statPath`.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop System-FS host API.
 * @param {string} targetDir Validated absolute destination directory.
 * @returns {Promise<TargetSiblingIndex>}
 */
async function loadTargetSiblingIndex(systemFs, targetDir) {
    const existingByExact = new Map();
    const existingByLower = new Map();
    const siblingNames = new Set();
    if (typeof systemFs.listDirectory !== "function") {
        return { existingByExact, existingByLower, incomplete: true, siblingNames };
    }
    /** @type {SystemDirListing | null} */
    let listing = null;
    try {
        listing = await systemFs.listDirectory(targetDir, { includeHidden: true });
    } catch (error) {
        if (isFailClosedHostError(error)) {
            throw error;
        }
        listing = null;
    }
    const incomplete = listing === null || typeof listing !== "object" || Boolean(listing.truncated);
    for (const rawEntry of Array.isArray(listing?.entries) ? listing.entries : []) {
        if (typeof rawEntry?.name === "string" && rawEntry.name.length > 0) {
            const record = {
                isDir: Boolean(rawEntry.isDir),
                name: rawEntry.name,
                path: typeof rawEntry.path === "string" ? rawEntry.path : "",
            };
            existingByExact.set(record.name, record);
            const lower = record.name.toLowerCase();
            siblingNames.add(lower);
            if (!existingByLower.has(lower)) {
                existingByLower.set(lower, record);
            }
        }
    }
    return { existingByExact, existingByLower, incomplete, siblingNames };
}

/**
 * Probes a source path via `systemFs.statPath`, returning `undefined` when `statPath` is absent,
 * `null` when missing/unreadable, or the stat record; rethrows fail-closed auth/lifecycle errors.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop System-FS host API.
 * @param {string} sourcePath Validated source system path.
 * @returns {Promise<SystemFsEntry | null | undefined>}
 */
async function probeSourceEntryStat(systemFs, sourcePath) {
    if (typeof systemFs.statPath !== "function") {
        return undefined;
    }
    try {
        const raw = await systemFs.statPath(sourcePath);
        return raw && typeof raw === "object" ? raw : null;
    } catch (error) {
        if (isFailClosedHostError(error)) {
            throw error;
        }
        return null;
    }
}

/**
 * Probes a candidate destination path via `systemFs.statPath`, rethrowing fail-closed host errors.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop System-FS host API.
 * @param {string} probePath Candidate destination system path.
 * @param {string} fallbackName Expected basename when stat omits `name`.
 * @returns {Promise<TargetSiblingRecord | null>}
 */
async function probeTargetEntry(systemFs, probePath, fallbackName) {
    if (typeof systemFs.statPath !== "function") {
        return null;
    }
    try {
        const raw = await systemFs.statPath(probePath);
        if (!raw || typeof raw !== "object") {
            return null;
        }
        return {
            isDir: Boolean(raw.isDir),
            name: typeof raw.name === "string" && raw.name.length > 0 ? raw.name : fallbackName,
            path: typeof raw.path === "string" && raw.path.length > 0 ? raw.path : probePath,
        };
    } catch (error) {
        if (isFailClosedHostError(error)) {
            throw error;
        }
        return null;
    }
}

/**
 * Removes an overwritten sibling entry from `siblingIndex`, preserving other case-variant siblings.
 * @param {TargetSiblingIndex} siblingIndex Mutable target sibling index.
 * @param {TargetSiblingRecord} existing Deleted sibling record.
 */
function removeSiblingRecord(siblingIndex, existing) {
    siblingIndex.existingByExact.delete(existing.name);
    const lowerName = existing.name.toLowerCase();
    if (siblingIndex.existingByLower.get(lowerName) === existing) {
        let replacement = null;
        for (const [name, record] of siblingIndex.existingByExact) {
            if (name.toLowerCase() === lowerName) {
                replacement = record;
                break;
            }
        }
        if (replacement !== null) {
            siblingIndex.existingByLower.set(lowerName, replacement);
        } else {
            siblingIndex.existingByLower.delete(lowerName);
            siblingIndex.siblingNames.delete(lowerName);
        }
    }
}

/**
 * Resolves the active vault root directory path asynchronously from `shell.getVaultSnapshot`.
 * @param {ShellPluginApi} shell Host Shell API.
 * @returns {Promise<string | null>}
 */
async function resolveActiveVaultPath(shell) {
    const snapshot = await Promise.resolve(shell?.getVaultSnapshot?.()).catch(() => null);
    const vaultPath = typeof snapshot?.vaultPath === "string" ? snapshot.vaultPath.trim() : "";
    return vaultPath.length > 0 && isSafeSystemPath(vaultPath) ? vaultPath : null;
}

/**
 * Checks whether `entry` is a non-symlink in-vault path whose `mode` is supported by `filesApi`
 * (allowing oversized non-`.nom` copies to fall back cleanly to `systemFs.copyEntries`).
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Candidate entry.
 * @param {"copy" | "move"} mode Transfer mode.
 * @param {string} vaultPath Active vault root path.
 * @param {Readonly<PluginFilesApi>} filesApi Plugin files API.
 * @returns {string | null}
 */
function resolveBridgeableInVaultSource(entry, mode, vaultPath, filesApi) {
    if (!entry || entry.isSymlink) {
        return null;
    }
    const sourceRel = resolveVaultRelativePathFromSystemPath(entry.path, vaultPath);
    if (!sourceRel) {
        return null;
    }
    if (mode === "copy") {
        if (entry.isDir) {
            return typeof filesApi.copyFolder === "function" ? sourceRel : null;
        }
        const isNomSource = Boolean(entry.isNom) || sourceRel.toLowerCase().endsWith(".nom");
        if (!isNomSource && isOversizedNonNomCopy(entry.sizeBytes)) {
            return null;
        }
        return typeof filesApi.copyVaultFile === "function" ? sourceRel : null;
    }
    if (entry.isDir) {
        return typeof filesApi.moveFolder === "function" ? sourceRel : null;
    }
    return typeof filesApi.moveVaultFile === "function" ? sourceRel : null;
}

/**
 * Allocates a collision-free duplicate name for `"rename"` policy, probing via `systemFs.statPath`
 * with bounded retries when the directory listing was incomplete or truncated.
 * @param {{
 *   baseName: string,
 *   separator: "/" | "\\",
 *   siblingIndex: TargetSiblingIndex,
 *   systemFs: Readonly<SystemFsHostApi>,
 *   targetDir: string,
 *   targetVaultDir: string,
 *   vaultPath: string,
 * }} args Naming inputs.
 * @returns {Promise<string | null>}
 */
async function resolveUniqueBridgeTargetName(args) {
    const { baseName, separator, siblingIndex, systemFs, targetDir, targetVaultDir, vaultPath } = args;
    if (!siblingIndex.incomplete || typeof systemFs.statPath !== "function") {
        return buildUniqueCopyName(baseName, siblingIndex.siblingNames, { alreadyLowercaseSet: true });
    }
    for (let attempt = 0; attempt < MAX_RENAME_PROBE_ATTEMPTS; attempt += 1) {
        const candidate = buildUniqueCopyName(baseName, siblingIndex.siblingNames, {
            alreadyLowercaseSet: true,
        });
        const candidateRel = joinDirectoryPath(targetVaultDir, candidate, "vault");
        const candidateSystemPath =
            resolveSystemPathFromVaultRelativePath(candidateRel, vaultPath, separator) ??
            joinDirectoryPath(targetDir, candidate, "system", separator);
        const collision = await probeTargetEntry(systemFs, candidateSystemPath, candidate);
        if (collision === null) {
            return candidate;
        }
        addSiblingRecord(siblingIndex, collision);
        siblingIndex.siblingNames.add(candidate.toLowerCase());
    }
    return null;
}

/**
 * Executes a transfer whose destination sits inside `vaultPath`, routing in-vault sources through
 * `context.files` and any non-bridgeable sources through `systemFs` (emitting `capability_unavailable`
 * when the fallback RPC is missing and preserving already-completed outcomes on mid-loop cancel).
 * @param {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   filesApi: Readonly<PluginFilesApi>,
 *   isCancelled?: () => boolean,
 *   mode: "copy" | "move",
 *   options: { conflictPolicy?: string, jobId?: string },
 *   separator: "/" | "\\",
 *   systemFs: Readonly<SystemFsHostApi>,
 *   targetDir: string,
 *   targetVaultDir: string,
 *   vaultPath: string,
 * }} args Transfer inputs.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult | null>}
 */
async function runInVaultTargetTransfer(args) {
    const {
        entries,
        filesApi,
        isCancelled,
        mode,
        options,
        separator,
        systemFs,
        targetDir,
        targetVaultDir,
        vaultPath,
    } = args;
    /** @type {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, sourceRel: string }>} */
    const bridged = [];
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const fallbackEntries = [];

    for (const entry of entries) {
        const sourceRel = resolveBridgeableInVaultSource(entry, mode, vaultPath, filesApi);
        if (sourceRel !== null) {
            bridged.push({ entry, sourceRel });
        } else {
            fallbackEntries.push(entry);
        }
    }
    if (bridged.length === 0) {
        return null;
    }

    const sanitizedOptions = sanitizeTransferOptions(options);
    const conflictPolicy = normalizeConflictPolicy(sanitizedOptions.conflictPolicy) ?? "fail";
    const siblingIndex = await loadTargetSiblingIndex(systemFs, targetDir);
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
    }
    /** @type {Array<SystemFsBatchOutcome>} */
    const outcomes = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];

    for (let index = 0; index < bridged.length; index += 1) {
        if (isCancelled?.()) {
            if (outcomes.length === 0) {
                throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
            }
            appendCancelledOutcomes(
                [
                    ...bridged.slice(index).map((item) => item.entry.path),
                    ...fallbackEntries.map((item) => item.path),
                ],
                outcomes,
                succeeded,
                skipped,
                failed
            );
            return { failed, outcomes, skipped, succeeded };
        }
        const item = bridged[index];
        try {
            const step = await executeInVaultSingleEntry({
                conflictPolicy,
                entry: item.entry,
                filesApi,
                mode,
                separator,
                siblingIndex,
                sourceRel: item.sourceRel,
                systemFs,
                targetDir,
                targetVaultDir,
                vaultPath,
            });
            if (step.fallback) {
                fallbackEntries.push(item.entry);
            } else if (step.outcome) {
                appendBatchOutcome(step.outcome, outcomes, succeeded, skipped, failed);
            }
        } catch (error) {
            if (isFailClosedHostError(error)) {
                throw error;
            }
            appendBatchOutcome(
                buildErrorBatchOutcome(item.entry.path, error),
                outcomes,
                succeeded,
                skipped,
                failed
            );
        }
    }

    if (fallbackEntries.length > 0) {
        if (isCancelled?.()) {
            if (outcomes.length === 0) {
                throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
            }
            appendCancelledOutcomes(
                fallbackEntries.map((item) => item.path),
                outcomes,
                succeeded,
                skipped,
                failed
            );
            return { failed, outcomes, skipped, succeeded };
        }
        const fallbackFn = mode === "copy" ? systemFs.copyEntries : systemFs.moveEntries;
        if (typeof fallbackFn === "function") {
            const rawFallback = await fallbackFn(
                fallbackEntries.map((item) => item.path),
                targetDir,
                sanitizedOptions
            );
            const normalized = normalizeTransferOutcomes(rawFallback, fallbackEntries, targetDir, separator);
            outcomes.push(...normalized.outcomes);
            succeeded.push(...normalized.succeeded);
            skipped.push(...normalized.skipped);
            failed.push(...normalized.failed);
        } else {
            appendCapabilityUnavailableOutcomes(fallbackEntries, outcomes, succeeded, skipped, failed);
        }
    }
    return { failed, outcomes, skipped, succeeded };
}

/**
 * Executes a move from inside `vaultPath` to an external desktop folder by copying via `systemFs`
 * first and then deleting the vault source via `context.files` so Stratomicon's index updates live.
 * Preserves already-moved outcomes on mid-loop cancellation and avoids reusing a completed host
 * `jobId` on the secondary sequential `moveEntries` RPC.
 * @param {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   filesApi: Readonly<PluginFilesApi>,
 *   isCancelled?: () => boolean,
 *   options: { conflictPolicy?: string, jobId?: string },
 *   separator: "/" | "\\",
 *   systemFs: Readonly<SystemFsHostApi>,
 *   targetDir: string,
 *   vaultPath: string,
 * }} args Transfer inputs.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult | null>}
 */
async function runVaultToExternalMove(args) {
    const { entries, filesApi, isCancelled, options, separator, systemFs, targetDir, vaultPath } = args;
    if (typeof systemFs.copyEntries !== "function") {
        return null;
    }
    /** @type {Array<{ entry: import("./fs_adapter.js").ExplorerEntry, sourceRel: string }>} */
    const vaultSources = [];
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const otherSources = [];

    for (const entry of entries) {
        const sourceRel = !entry.isSymlink ? resolveVaultRelativePathFromSystemPath(entry.path, vaultPath) : null;
        const canDeleteSource =
            sourceRel !== null &&
            (entry.isDir ? typeof filesApi.deleteFolder === "function" : typeof filesApi.deleteVaultFile === "function");
        if (canDeleteSource && sourceRel !== null) {
            vaultSources.push({ entry, sourceRel });
        } else {
            otherSources.push(entry);
        }
    }
    if (vaultSources.length === 0) {
        return null;
    }
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
    }

    const sanitizedOptions = sanitizeTransferOptions(options);
    const rawCopy = await systemFs.copyEntries(
        vaultSources.map((item) => item.entry.path),
        targetDir,
        sanitizedOptions
    );
    const copyResult = normalizeTransferOutcomes(
        rawCopy,
        vaultSources.map((item) => item.entry),
        targetDir,
        separator
    );
    const sourceMetaByPath = new Map(
        vaultSources.map((item) => [normalizePathCompareKey(item.entry.path, "system"), item])
    );
    /** @type {Array<SystemFsBatchOutcome>} */
    const outcomes = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];
    let sawHostCancelled = false;

    for (let index = 0; index < copyResult.outcomes.length; index += 1) {
        if (isCancelled?.()) {
            appendCancelledOutcomes(
                [
                    ...copyResult.outcomes.slice(index).map((item) => item.sourcePath),
                    ...otherSources.map((item) => item.path),
                ],
                outcomes,
                succeeded,
                skipped,
                failed
            );
            return { failed, outcomes, skipped, succeeded };
        }
        const outcome = copyResult.outcomes[index];
        if (outcome.errorCode === JOB_CANCELLED_ERROR_CODE) {
            sawHostCancelled = true;
        }
        if (outcome.status !== "ok") {
            appendBatchOutcome(outcome, outcomes, succeeded, skipped, failed);
            continue;
        }
        const sourceMeta = sourceMetaByPath.get(normalizePathCompareKey(outcome.sourcePath, "system"));
        if (!sourceMeta) {
            appendBatchOutcome(
                {
                    destinationPath: outcome.destinationPath,
                    errorCode: "operation_failed",
                    sourcePath: outcome.sourcePath,
                    status: "error",
                },
                outcomes,
                succeeded,
                skipped,
                failed
            );
            continue;
        }
        try {
            if (sourceMeta.entry.isDir) {
                await filesApi.deleteFolder?.(sourceMeta.sourceRel, { recursive: true });
            } else {
                await filesApi.deleteVaultFile?.(sourceMeta.sourceRel);
            }
            appendBatchOutcome(outcome, outcomes, succeeded, skipped, failed);
        } catch (error) {
            if (isFailClosedHostError(error)) {
                throw error;
            }
            appendBatchOutcome(
                buildErrorBatchOutcome(outcome.sourcePath, error, outcome.destinationPath),
                outcomes,
                succeeded,
                skipped,
                failed
            );
        }
    }

    if (otherSources.length > 0) {
        if (isCancelled?.() || sawHostCancelled) {
            appendCancelledOutcomes(
                otherSources.map((item) => item.path),
                outcomes,
                succeeded,
                skipped,
                failed
            );
            return { failed, outcomes, skipped, succeeded };
        }
        if (typeof systemFs.moveEntries === "function") {
            const rawOther = await systemFs.moveEntries(
                otherSources.map((item) => item.path),
                targetDir,
                stripJobIdFromTransferOptions(sanitizedOptions)
            );
            const normalizedOther = normalizeTransferOutcomes(rawOther, otherSources, targetDir, separator);
            outcomes.push(...normalizedOther.outcomes);
            succeeded.push(...normalizedOther.succeeded);
            skipped.push(...normalizedOther.skipped);
            failed.push(...normalizedOther.failed);
        } else {
            appendCapabilityUnavailableOutcomes(otherSources, outcomes, succeeded, skipped, failed);
        }
    }
    return { failed, outcomes, skipped, succeeded };
}

/**
 * Strips `jobId` from sanitized transfer options before invoking a secondary sequential host RPC
 * so a completed primary `jobId` is never reused.
 * @param {SystemTransferOptions} sanitizedOptions Sanitized primary transfer options.
 * @returns {SystemTransferOptions}
 */
function stripJobIdFromTransferOptions(sanitizedOptions) {
    return sanitizedOptions.conflictPolicy ? { conflictPolicy: sanitizedOptions.conflictPolicy } : {};
}

/**
 * @typedef {{
 *   existingByExact: Map<string, TargetSiblingRecord>,
 *   existingByLower: Map<string, TargetSiblingRecord>,
 *   incomplete: boolean,
 *   siblingNames: Set<string>,
 * }} TargetSiblingIndex
 */

/**
 * @typedef {{
 *   isDir: boolean,
 *   name: string,
 *   path: string,
 * }} TargetSiblingRecord
 */

/**
 * @typedef {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   isCancelled?: () => boolean,
 *   mode: "copy" | "move",
 *   options: { conflictPolicy?: string, jobId?: string },
 *   separator: "/" | "\\",
 *   shell: ShellPluginApi,
 *   systemFs: Readonly<SystemFsHostApi>,
 *   targetDir: string,
 * }} VaultBridgeParams
 */
