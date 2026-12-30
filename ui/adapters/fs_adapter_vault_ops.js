// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Vault v1 fallback file/folder mutation operations (`copy`, `move`, `delete`, and conflict-policy
 * batch orchestration) extracted from `fs_adapter_vault.js` for clear responsibility separation.
 */

import { isSafeVaultRelativePath, UTF8_DECODER_FATAL } from "../domain/file_browser_path_security.js";
import { buildUniqueCopyName, joinDirectoryPath } from "../domain/file_browser_paths.js";
import {
    appendBatchOutcome,
    buildErrorBatchOutcome,
    createCodedError,
} from "./fs_adapter_outcome_helpers.js";

const MAX_VAULT_TEXT_COPY_BYTES = 2 * 1024 * 1024;

/**
 * Deletes one entry inside Vault v1 fallback mode, gating non-`.nom` files honestly.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Entry to delete.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 */
export async function deleteSingleVaultEntry(entry, filesApi, transport) {
    if (!isSafeVaultRelativePath(entry?.path)) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    if (typeof entry.name !== "string" || entry.name.length === 0 || entry.name.includes("/")) {
        throw createCodedError("Invalid entry name.", "invalid_path");
    }
    if (entry.isDir) {
        if (typeof filesApi?.deleteFolder === "function") {
            await filesApi.deleteFolder(entry.path, { recursive: true });
            return;
        }
        throw createCodedError(
            "Deleting folders requires Stratomicon deleteFolder or system_fs:write support.",
            "capability_unavailable"
        );
    }
    if (entry.documentId && typeof transport?.deleteEntity === "function") {
        await transport.deleteEntity(entry.documentId);
        return;
    }
    const legacyTransport = /** @type {Record<string, any> | null | undefined} */ (transport);
    if (entry.documentId && typeof legacyTransport?.deleteDocument === "function") {
        await legacyTransport.deleteDocument(entry.documentId);
        return;
    }
    if (typeof filesApi?.deleteVaultFile === "function") {
        await filesApi.deleteVaultFile(entry.path);
        return;
    }
    throw createCodedError(
        "Deleting non-.nom files requires Stratomicon deleteVaultFile or system_fs:write support.",
        "capability_unavailable"
    );
}

/**
 * Executes a Vault fallback copy or move batch against `targetDir` using one-pass sibling indexing
 * and structured per-item outcome classification.
 * @param {{
 *   entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   isCancelled?: () => boolean,
 *   loadProjection: (includeHidden: boolean) => Promise<import("./fs_adapter_vault_projection.js").VaultProjection>,
 *   mode: "copy" | "move",
 *   options?: { conflictPolicy?: string, jobId?: string },
 *   pruneRecentPath: (path: string, isDir?: boolean) => Promise<void> | void,
 *   targetDir: string,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} params Batch transfer parameters.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
export async function runVaultTransferBatch(params) {
    const {
        entries, filesApi, isCancelled, loadProjection, mode, options, pruneRecentPath, targetDir, transport,
    } = params;
    if (targetDir !== "" && !isSafeVaultRelativePath(targetDir)) {
        throw new Error("Invalid target folder path.");
    }
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
    }
    const conflictPolicy = normalizeVaultConflictPolicy(options?.conflictPolicy);
    const projection = await loadProjection(true);
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
    }
    const { targetByLowerName, targetSiblings } = buildTargetChildIndex(projection, targetDir);
    const executeEntry = mode === "copy" ? copyVaultEntryWithPolicy : moveVaultEntryWithPolicy;

    /** @type {Array<SystemFsBatchOutcome>} */
    const outcomes = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const succeeded = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const skipped = [];
    /** @type {Array<SystemFsBatchOutcome>} */
    const failed = [];

    for (const entry of entries) {
        if (isCancelled?.()) {
            throw createCodedError("Transfer cancelled.", "system_fs_job_cancelled");
        }
        try {
            const outcome = await executeEntry({
                conflictPolicy,
                entry,
                filesApi,
                pruneRecentPath,
                targetByLowerName,
                targetDir,
                targetSiblings,
                transport,
            });
            appendBatchOutcome(outcome, outcomes, succeeded, skipped, failed);
        } catch (error) {
            appendBatchOutcome(
                buildErrorBatchOutcome(entry?.path, error),
                outcomes,
                succeeded,
                skipped,
                failed
            );
        }
    }
    return { failed, outcomes, skipped, succeeded };
}

/**
 * Validates that `entry` carries a safe vault-relative path and single-segment name.
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Candidate entry.
 */
function assertValidVaultSourceEntry(entry) {
    if (
        !isSafeVaultRelativePath(entry?.path) ||
        typeof entry?.name !== "string" ||
        entry.name.length === 0 ||
        entry.name.includes("/")
    ) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
}

/**
 * Builds both the lowercased sibling name set and lookup map for `dirPath` in a single pass.
 * @param {{ childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>> }} projection Vault projection.
 * @param {string} dirPath Directory path.
 * @returns {{ targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>, targetSiblings: Set<string> }}
 */
function buildTargetChildIndex(projection, dirPath) {
    const targetByLowerName = new Map();
    const targetSiblings = new Set();
    for (const entry of projection.childrenByDir.get(dirPath) ?? []) {
        const lowerName = entry.name.toLowerCase();
        targetSiblings.add(lowerName);
        targetByLowerName.set(lowerName, entry);
    }
    return { targetByLowerName, targetSiblings };
}

/**
 * Copies one vault file or folder into `targetDir` while honoring `conflictPolicy` without destructive pre-deletes.
 * @param {VaultTransferEntryOptions} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultEntryWithPolicy(options) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetByLowerName,
        targetDir,
        targetSiblings,
        transport,
    } = options;
    assertValidVaultSourceEntry(entry);
    if (entry.isDir) {
        return copyVaultFolderWithPolicy(options);
    }
    const hasNativeCopy = typeof filesApi?.copyVaultFile === "function";
    const usesCreateRawText =
        typeof filesApi?.createRawTextFile === "function" ||
        typeof transport?.createRawTextFile === "function";
    const hasTextCopy =
        typeof transport?.readVaultFileBase64 === "function" &&
        (usesCreateRawText || typeof transport?.saveRawTextFile === "function");
    if (!hasNativeCopy && !hasTextCopy) {
        throw createCodedError(
            "Copying files requires Stratomicon system_fs:write host support.",
            "capability_unavailable"
        );
    }

    const existing = targetByLowerName.get(entry.name.toLowerCase()) ?? null;
    let targetName = entry.name;
    if (existing !== null) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        }
    }

    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destinationPath)) {
        throw createCodedError("Target file path is invalid.", "invalid_path");
    }
    if (conflictPolicy === "overwrite" && destinationPath.toLowerCase() === entry.path.toLowerCase()) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }

    /** @type {string | null} */
    let decodedPayload = null;
    if (!hasNativeCopy) {
        if (destinationPath.toLowerCase().endsWith(".nom")) {
            throw createCodedError(
                "Copying .nom documents requires Stratomicon copyVaultFile or system_fs:write support.",
                "unsupported_nom_copy"
            );
        }
        if (
            typeof entry.sizeBytes === "number" &&
            Number.isFinite(entry.sizeBytes) &&
            entry.sizeBytes > MAX_VAULT_TEXT_COPY_BYTES
        ) {
            throw createCodedError(
                "Copying files larger than 2 MiB requires Stratomicon copyVaultFile or system_fs:write support.",
                "file_too_large"
            );
        }
        decodedPayload = await readValidatedVaultTextPayload(entry.path, transport);
    }
    let overwriteViaRawSave = false;
    if (
        existing !== null &&
        conflictPolicy === "overwrite" &&
        existing.path.toLowerCase() !== entry.path.toLowerCase()
    ) {
        const hasSaveRawText = typeof transport?.saveRawTextFile === "function";
        const legacyTransport = /** @type {Record<string, any> | null | undefined} */ (transport);
        const canDeleteExisting = existing.isDir
            ? typeof filesApi?.deleteFolder === "function"
            : Boolean(
                  (existing.documentId &&
                      (typeof transport?.deleteEntity === "function" ||
                          typeof legacyTransport?.deleteDocument === "function")) ||
                      typeof filesApi?.deleteVaultFile === "function"
              );
        const canOverwriteInPlace = !existing.isDir && !hasNativeCopy && existing.path === destinationPath;
        const usesRawSaveOnly =
            canOverwriteInPlace && hasSaveRawText && (!usesCreateRawText || !canDeleteExisting);
        if (usesRawSaveOnly) {
            overwriteViaRawSave = true;
        } else {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            await pruneRecentPath(existing.path, existing.isDir);
            const lowerExisting = entry.name.toLowerCase();
            targetByLowerName.delete(lowerExisting);
            targetSiblings.delete(lowerExisting);
        }
    }

    if (hasNativeCopy) {
        await filesApi.copyVaultFile(entry.path, destinationPath);
    } else if (overwriteViaRawSave) {
        await transport.saveRawTextFile(destinationPath, /** @type {string} */ (decodedPayload), null);
    } else {
        await writeVaultTextCopy(destinationPath, /** @type {string} */ (decodedPayload), filesApi, transport);
    }
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Recursively copies one vault folder via `context.files.copyFolder` while enforcing self-target and conflict guards.
 * @param {VaultTransferEntryOptions} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultFolderWithPolicy(options) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetByLowerName,
        targetDir,
        targetSiblings,
        transport,
    } = options;
    const lowerSource = entry.path.toLowerCase();
    const lowerTargetDir = targetDir.toLowerCase();
    if (lowerTargetDir === lowerSource || lowerTargetDir.startsWith(`${lowerSource}/`)) {
        throw createCodedError("Cannot copy a folder into itself.", "self_target");
    }
    if (typeof filesApi?.copyFolder !== "function") {
        throw createCodedError(
            "Copying folders requires Stratomicon copyFolder or system_fs:write support.",
            "unsupported_folder_copy"
        );
    }
    const existing = targetByLowerName.get(entry.name.toLowerCase()) ?? null;
    let targetName = entry.name;
    if (existing !== null) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        }
    }
    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destinationPath)) {
        throw createCodedError("Target folder path is invalid.", "invalid_path");
    }
    if (conflictPolicy === "overwrite" && destinationPath.toLowerCase() === lowerSource) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (existing !== null && conflictPolicy === "overwrite" && existing.path.toLowerCase() !== lowerSource) {
        await deleteSingleVaultEntry(existing, filesApi, transport);
        await pruneRecentPath(existing.path, existing.isDir);
        const lowerExisting = entry.name.toLowerCase();
        targetByLowerName.delete(lowerExisting);
        targetSiblings.delete(lowerExisting);
    }
    await filesApi.copyFolder(entry.path, destinationPath);
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Decodes a Base64 string to UTF-8 text when within `maxBytes`, valid, and NUL-free, or returns `null`.
 * @param {string} base64Text Base64 payload.
 * @param {number} [maxBytes] Maximum inclusive decoded byte limit.
 * @returns {string | null}
 */
function decodeBase64ToUtf8IfText(base64Text, maxBytes = MAX_VAULT_TEXT_COPY_BYTES) {
    if (exceedsBase64ByteLimit(base64Text, maxBytes)) {
        return null;
    }
    try {
        const binaryString = globalThis.atob(base64Text);
        if (binaryString.length > maxBytes) {
            return null;
        }
        const bytes = new Uint8Array(binaryString.length);
        for (let index = 0; index < binaryString.length; index += 1) {
            const code = binaryString.charCodeAt(index);
            if (code === 0) {
                return null;
            }
            bytes[index] = code;
        }
        return UTF8_DECODER_FATAL.decode(bytes);
    } catch {
        return null;
    }
}

/**
 * Checks whether a Base64 string decodes to more than `maxBytes` bytes without calling `atob()`.
 * @param {string} base64Text Base64 payload.
 * @param {number} maxBytes Maximum inclusive decoded byte count.
 * @returns {boolean}
 */
function exceedsBase64ByteLimit(base64Text, maxBytes) {
    const maxEncodedChars = Math.ceil(maxBytes / 3) * 4;
    if (base64Text.length < maxEncodedChars - 1) {
        return false;
    }
    let nonWhitespaceCount = 0;
    let trailingPadding = 0;
    for (let index = 0; index < base64Text.length; index += 1) {
        const code = base64Text.charCodeAt(index);
        if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
            continue;
        }
        nonWhitespaceCount += 1;
        if (code === 0x3d) {
            trailingPadding += 1;
        } else {
            trailingPadding = 0;
        }
        if (nonWhitespaceCount > maxEncodedChars + 2) {
            return true;
        }
    }
    const decodedBytes = Math.floor((nonWhitespaceCount * 3) / 4) - Math.min(trailingPadding, 2);
    return decodedBytes > maxBytes;
}

/**
 * Moves one vault file or folder into `targetDir` with explicit `targetName`.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Entry to move.
 * @param {string} targetDir Target vault-relative folder (`""` for root).
 * @param {string} targetName Destination entry name.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @returns {Promise<string>}
 */
async function moveSingleVaultEntry(entry, targetDir, targetName, filesApi) {
    if (!isSafeVaultRelativePath(entry?.path)) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
    const targetPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(targetPath)) {
        throw createCodedError("Target path is invalid.", "invalid_path");
    }
    if (targetPath === entry.path) {
        return targetPath;
    }
    if (entry.isDir) {
        if (typeof filesApi?.moveFolder === "function") {
            await filesApi.moveFolder(entry.path, targetPath);
            return targetPath;
        }
        throw createCodedError(
            "Moving folders requires Stratomicon moveFolder or system_fs:write support.",
            "capability_unavailable"
        );
    }
    if (typeof filesApi?.moveVaultFile !== "function") {
        throw createCodedError("Moving files is unavailable in this host.", "capability_unavailable");
    }
    await filesApi.moveVaultFile(entry.path, targetPath);
    return targetPath;
}

/**
 * Moves one vault file or folder into `targetDir` while honoring `conflictPolicy` and verifying capabilities first.
 * @param {VaultTransferEntryOptions} options Move operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function moveVaultEntryWithPolicy(options) {
    const {
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetByLowerName,
        targetDir,
        targetSiblings,
        transport,
    } = options;
    assertValidVaultSourceEntry(entry);
    const directPath = joinDirectoryPath(targetDir, entry.name, "vault");
    if (!isSafeVaultRelativePath(directPath)) {
        throw createCodedError("Target path is invalid.", "invalid_path");
    }
    const lowerSource = entry.path.toLowerCase();
    const lowerTargetDir = targetDir.toLowerCase();
    if (entry.isDir && (lowerTargetDir === lowerSource || lowerTargetDir.startsWith(`${lowerSource}/`))) {
        throw createCodedError("Cannot move a folder into itself.", "self_target");
    }
    if (directPath.toLowerCase() === lowerSource) {
        return { destinationPath: directPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (entry.isDir && typeof filesApi?.moveFolder !== "function") {
        throw createCodedError(
            "Moving folders requires Stratomicon moveFolder or system_fs:write support.",
            "capability_unavailable"
        );
    }
    if (!entry.isDir && typeof filesApi?.moveVaultFile !== "function") {
        throw createCodedError("Moving files is unavailable in this host.", "capability_unavailable");
    }

    const existing = targetByLowerName.get(entry.name.toLowerCase()) ?? null;
    let targetName = entry.name;
    if (existing !== null && existing.path.toLowerCase() !== lowerSource) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        } else if (conflictPolicy === "overwrite") {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            await pruneRecentPath(existing.path, existing.isDir);
            const lowerExisting = entry.name.toLowerCase();
            targetByLowerName.delete(lowerExisting);
            targetSiblings.delete(lowerExisting);
        }
    }

    const destinationPath = await moveSingleVaultEntry(entry, targetDir, targetName, filesApi);
    await pruneRecentPath(entry.path, Boolean(entry.isDir));
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Normalizes an optional conflict policy token into one of `"fail"`, `"overwrite"`, `"rename"`, or `"skip"`.
 * @param {unknown} rawPolicy Raw conflict policy token.
 * @returns {"fail" | "overwrite" | "rename" | "skip"}
 */
function normalizeVaultConflictPolicy(rawPolicy) {
    if (rawPolicy === "overwrite" || rawPolicy === "rename" || rawPolicy === "skip") {
        return rawPolicy;
    }
    return "fail";
}

/**
 * Reads and validates a UTF-8 text payload from `transport.readVaultFileBase64`, rejecting missing or binary payloads.
 * @param {string} sourcePath Source vault-relative path.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 * @returns {Promise<string>}
 */
async function readValidatedVaultTextPayload(sourcePath, transport) {
    const binary = await transport.readVaultFileBase64(sourcePath);
    if (typeof binary?.bytesBase64 !== "string") {
        throw createCodedError("Failed to read source file content.", "read_failed");
    }
    if (
        (typeof binary?.sizeBytes === "number" &&
            Number.isFinite(binary.sizeBytes) &&
            binary.sizeBytes > MAX_VAULT_TEXT_COPY_BYTES) ||
        exceedsBase64ByteLimit(binary.bytesBase64, MAX_VAULT_TEXT_COPY_BYTES)
    ) {
        throw createCodedError(
            "Copying files larger than 2 MiB requires Stratomicon copyVaultFile or system_fs:write support.",
            "file_too_large"
        );
    }
    const decoded = decodeBase64ToUtf8IfText(binary.bytesBase64, MAX_VAULT_TEXT_COPY_BYTES);
    if (decoded === null) {
        throw createCodedError(
            "Copying binary files requires Stratomicon copyVaultFile or system_fs:write support.",
            "binary_copy_unsupported"
        );
    }
    return decoded;
}

/**
 * Returns the immediate batch outcome for `"fail"` or `"skip"` conflict policies, or `null` to continue.
 * @param {"fail" | "overwrite" | "rename" | "skip"} conflictPolicy Active conflict policy.
 * @param {string} sourcePath Source entry path.
 * @returns {SystemFsBatchOutcome | null}
 */
function resolveEarlyConflictOutcome(conflictPolicy, sourcePath) {
    if (conflictPolicy === "fail") {
        return { destinationPath: null, errorCode: "system_fs_conflict", sourcePath, status: "error" };
    }
    if (conflictPolicy === "skip") {
        return { destinationPath: null, errorCode: null, sourcePath, status: "skipped" };
    }
    return null;
}

/**
 * Writes a decoded UTF-8 text copy preferring `createRawTextFile` before legacy `saveRawTextFile`.
 * @param {string} targetPath Destination vault-relative path.
 * @param {string} content UTF-8 text payload.
 * @param {Readonly<PluginFilesApi> | undefined} filesApi Plugin files API.
 * @param {Readonly<ScopedPluginTransport>} transport Scoped host transport.
 */
async function writeVaultTextCopy(targetPath, content, filesApi, transport) {
    if (typeof filesApi?.createRawTextFile === "function") {
        await filesApi.createRawTextFile(targetPath, content);
        return;
    }
    if (typeof transport?.createRawTextFile === "function") {
        await transport.createRawTextFile(targetPath, content);
        return;
    }
    if (typeof transport?.saveRawTextFile === "function") {
        await transport.saveRawTextFile(targetPath, content, null);
        return;
    }
    throw createCodedError(
        "Copying files requires Stratomicon system_fs:write host support.",
        "capability_unavailable"
    );
}

/**
 * @typedef {{
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   pruneRecentPath: (path: string, isDir?: boolean) => Promise<void> | void,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} VaultTransferEntryOptions
 */
