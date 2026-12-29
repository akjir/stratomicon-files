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
} from "./fs_adapter_outcome_helpers.js";
import { normalizeTransferOutcomes, sanitizeTransferOptions } from "./fs_adapter_system_codec.js";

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
        throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
    }
    if (!vaultPath) {
        return null;
    }
    const targetVaultDir = resolveVaultDirRelativePathFromSystemPath(targetDir, vaultPath);
    if (targetVaultDir !== null) {
        return runInVaultTargetTransfer({
            entries, filesApi, isCancelled, mode, options, separator, systemFs, targetDir, targetVaultDir, vaultPath,
        });
    }
    if (mode !== "move") {
        return null;
    }
    return runVaultToExternalMove({
        entries, filesApi, isCancelled, options, separator, systemFs, targetDir, vaultPath,
    });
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
 * Executes a single in-vault file/folder move or file copy via `context.files` with conflict policy handling.
 * @param {{
 *   conflictPolicy: string,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   existingByLower: Map<string, { isDir: boolean, name: string, path: string }>,
 *   filesApi: Readonly<PluginFilesApi>,
 *   mode: "copy" | "move",
 *   separator: "/" | "\\",
 *   siblingNames: Set<string>,
 *   sourceRel: string,
 *   targetDir: string,
 *   targetVaultDir: string,
 *   vaultPath: string,
 * }} args Operation inputs.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function executeInVaultSingleEntry(args) {
    const {
        conflictPolicy, entry, existingByLower, filesApi, mode,
        separator, siblingNames, sourceRel, targetDir, targetVaultDir, vaultPath,
    } = args;
    const baseName =
        typeof entry.name === "string" && entry.name.length > 0 ? entry.name : extractBasename(sourceRel);
    if (!isSafeSingleSegment(baseName)) {
        return { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" };
    }
    const lowerSourceRel = sourceRel.toLowerCase();
    const lowerTargetDir = targetVaultDir.toLowerCase();
    if (entry.isDir && (lowerTargetDir === lowerSourceRel || lowerTargetDir.startsWith(`${lowerSourceRel}/`))) {
        return { destinationPath: null, errorCode: "self_target", sourcePath: entry.path, status: "error" };
    }

    const directDestRel = joinDirectoryPath(targetVaultDir, baseName, "vault");
    const isSameRel = directDestRel.toLowerCase() === lowerSourceRel;
    const existing = existingByLower.get(baseName.toLowerCase()) ?? null;
    const isSamePath =
        existing !== null &&
        normalizePathCompareKey(existing.path, "system") === normalizePathCompareKey(entry.path, "system");
    let targetName = baseName;

    if (mode === "move" && (isSamePath || isSameRel)) {
        if (!isSafeVaultRelativePath(directDestRel)) {
            return { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" };
        }
        const destSystemPath =
            resolveSystemPathFromVaultRelativePath(directDestRel, vaultPath, separator) ??
            joinDirectoryPath(targetDir, baseName, "system", separator);
        return { destinationPath: destSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (conflictPolicy === "overwrite" && (isSamePath || isSameRel)) {
        return { destinationPath: entry.path, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (existing !== null) {
        if (conflictPolicy === "skip") {
            return { destinationPath: null, errorCode: null, sourcePath: entry.path, status: "skipped" };
        }
        if (conflictPolicy === "fail") {
            return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath: entry.path, status: "error" };
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(baseName, siblingNames, { alreadyLowercaseSet: true });
        } else if (conflictPolicy === "overwrite") {
            await deleteVaultDestination(existing, vaultPath, filesApi);
            const lowerExisting = baseName.toLowerCase();
            existingByLower.delete(lowerExisting);
            siblingNames.delete(lowerExisting);
        }
    }

    const destRel = joinDirectoryPath(targetVaultDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destRel)) {
        return { destinationPath: null, errorCode: "invalid_path", sourcePath: entry.path, status: "error" };
    }
    const destSystemPath =
        resolveSystemPathFromVaultRelativePath(destRel, vaultPath, separator) ??
        joinDirectoryPath(targetDir, targetName, "system", separator);
    if (mode === "move" && destRel.toLowerCase() === lowerSourceRel) {
        return { destinationPath: destSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" };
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
    siblingNames.add(targetName.toLowerCase());
    existingByLower.set(targetName.toLowerCase(), {
        isDir: entry.isDir,
        name: targetName,
        path: destSystemPath,
    });
    return { destinationPath: destSystemPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Builds a lowercased lookup map of existing direct entries in `targetDir` via `systemFs.listDirectory`.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop System-FS host API.
 * @param {string} targetDir Validated absolute destination directory.
 * @returns {Promise<{ existingByLower: Map<string, { isDir: boolean, name: string, path: string }>, siblingNames: Set<string> }>}
 */
async function loadTargetSiblingIndex(systemFs, targetDir) {
    const existingByLower = new Map();
    const siblingNames = new Set();
    if (typeof systemFs.listDirectory !== "function") {
        return { existingByLower, siblingNames };
    }
    const listing = await systemFs.listDirectory(targetDir, { includeHidden: true }).catch(() => null);
    for (const rawEntry of Array.isArray(listing?.entries) ? listing.entries : []) {
        if (typeof rawEntry?.name === "string" && rawEntry.name.length > 0) {
            const lower = rawEntry.name.toLowerCase();
            siblingNames.add(lower);
            existingByLower.set(lower, {
                isDir: Boolean(rawEntry.isDir),
                name: rawEntry.name,
                path: typeof rawEntry.path === "string" ? rawEntry.path : "",
            });
        }
    }
    return { existingByLower, siblingNames };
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
 * Checks whether `entry` is a non-symlink in-vault path whose `mode` is supported by `filesApi`.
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
        return typeof filesApi.copyVaultFile === "function" ? sourceRel : null;
    }
    if (entry.isDir) {
        return typeof filesApi.moveFolder === "function" ? sourceRel : null;
    }
    return typeof filesApi.moveVaultFile === "function" ? sourceRel : null;
}

/**
 * Executes a transfer whose destination sits inside `vaultPath`, routing in-vault sources through
 * `context.files` and any non-bridgeable sources through `systemFs`.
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
    const { entries, filesApi, isCancelled, mode, options, separator, systemFs, targetDir, targetVaultDir, vaultPath } = args;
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
    const conflictPolicy = sanitizedOptions.conflictPolicy ?? "fail";
    const { existingByLower, siblingNames } = await loadTargetSiblingIndex(systemFs, targetDir);
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
    }
    /** @type {Array<SystemFsBatchOutcome>} */
    const outcomes = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];

    for (const item of bridged) {
        if (isCancelled?.()) {
            throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
        }
        try {
            const outcome = await executeInVaultSingleEntry({
                conflictPolicy, entry: item.entry, existingByLower, filesApi, mode,
                separator, siblingNames, sourceRel: item.sourceRel, targetDir, targetVaultDir, vaultPath,
            });
            appendBatchOutcome(outcome, outcomes, succeeded, skipped, failed);
        } catch (error) {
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
            throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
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
        }
    }
    return { failed, outcomes, skipped, succeeded };
}

/**
 * Executes a move from inside `vaultPath` to an external desktop folder by copying via `systemFs`
 * first and then deleting the vault source via `context.files` so Stratomicon's index updates live.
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

    for (const outcome of copyResult.outcomes) {
        if (isCancelled?.()) {
            throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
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
            appendBatchOutcome(
                buildErrorBatchOutcome(outcome.sourcePath, error, outcome.destinationPath),
                outcomes,
                succeeded,
                skipped,
                failed
            );
        }
    }

    if (otherSources.length > 0 && typeof systemFs.moveEntries === "function") {
        if (isCancelled?.()) {
            throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
        }
        const rawOther = await systemFs.moveEntries(
            otherSources.map((item) => item.path),
            targetDir,
            sanitizedOptions
        );
        const normalizedOther = normalizeTransferOutcomes(rawOther, otherSources, targetDir, separator);
        outcomes.push(...normalizedOther.outcomes);
        succeeded.push(...normalizedOther.succeeded);
        skipped.push(...normalizedOther.skipped);
        failed.push(...normalizedOther.failed);
    }
    return { failed, outcomes, skipped, succeeded };
}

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
