// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Vault v1 fallback file/folder mutation operations (`copy`, `move`, `delete`, and conflict-policy
 * batch orchestration) extracted from `fs_adapter_vault.js` for clear responsibility separation.
 */

import {
    isSafeSingleSegment,
    isSafeVaultRelativePath,
    UTF8_DECODER_FATAL,
} from "../domain/file_browser_path_security.js";
import { buildUniqueCopyName, joinDirectoryPath } from "../domain/file_browser_paths.js";
import {
    appendBatchOutcome,
    buildErrorBatchOutcome,
    createCodedError,
    JOB_CANCELLED_ERROR_CODE,
    normalizeConflictPolicy,
} from "./fs_adapter_outcome_helpers.js";

const MAX_VAULT_FOLDER_COPY_BYTES = 256 * 1024 * 1024;
const MAX_VAULT_FOLDER_COPY_DEPTH = 64;
const MAX_VAULT_FOLDER_COPY_FILES = 5_000;
const MAX_VAULT_NATIVE_COPY_BYTES = 32 * 1024 * 1024;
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
    if (!isSafeSingleSegment(entry?.name)) {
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
 * Executes a Vault fallback copy or move batch against `targetDir` using one-pass sibling indexing,
 * platform case-sensitivity, and structured per-item outcome classification.
 * @param {{
 *   caseInsensitive?: boolean,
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
        caseInsensitive = false,
        entries,
        filesApi,
        isCancelled,
        loadProjection,
        mode,
        options,
        pruneRecentPath,
        targetDir,
        transport,
    } = params;
    if (targetDir !== "" && !isSafeVaultRelativePath(targetDir)) {
        throw createCodedError("Invalid target folder path.", "invalid_path");
    }
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
    }
    const conflictPolicy = normalizeConflictPolicy(options?.conflictPolicy) ?? "fail";
    const projection = await loadProjection(true);
    if (isCancelled?.()) {
        throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
    }
    const targetIndex = buildTargetChildIndex(projection, targetDir);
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
            throw createCodedError("Transfer cancelled.", JOB_CANCELLED_ERROR_CODE);
        }
        try {
            const outcome = await executeEntry({
                caseInsensitive,
                conflictPolicy,
                entry,
                filesApi,
                projection,
                pruneRecentPath,
                targetDir,
                targetIndex,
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
 * Registers a newly created or moved destination entry into the mutable target sibling index.
 * @param {VaultTargetChildIndex} targetIndex Mutable target directory index.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Created or moved entry.
 */
function addTargetIndexEntry(targetIndex, entry) {
    targetIndex.byExactName.set(entry.name, entry);
    const lowerName = entry.name.toLowerCase();
    targetIndex.byLowerName.set(lowerName, entry);
    targetIndex.siblingsLower.add(lowerName);
}

/**
 * Compares two vault-relative paths using platform case sensitivity.
 * @param {string} left First vault-relative path.
 * @param {string} right Second vault-relative path.
 * @param {boolean} caseInsensitive True on Windows.
 * @returns {boolean}
 */
function areVaultPathsEqual(left, right, caseInsensitive) {
    return caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Validates that `entry` carries a safe vault-relative path and cross-platform single-segment name.
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Candidate entry.
 */
function assertValidVaultSourceEntry(entry) {
    if (!isSafeVaultRelativePath(entry?.path) || !isSafeSingleSegment(entry?.name)) {
        throw createCodedError("Invalid entry path.", "invalid_path");
    }
}

/**
 * Builds exact-name, lower-name, and lowercase sibling name indices for `dirPath` in one pass.
 * @param {{ childrenByDir: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>> }} projection Vault projection.
 * @param {string} dirPath Directory path.
 * @returns {VaultTargetChildIndex}
 */
function buildTargetChildIndex(projection, dirPath) {
    const byExactName = new Map();
    const byLowerName = new Map();
    const siblingsLower = new Set();
    for (const entry of projection.childrenByDir.get(dirPath) ?? []) {
        byExactName.set(entry.name, entry);
        const lowerName = entry.name.toLowerCase();
        siblingsLower.add(lowerName);
        if (!byLowerName.has(lowerName)) {
            byLowerName.set(lowerName, entry);
        }
    }
    return { byExactName, byLowerName, siblingsLower };
}

/**
 * Copies one vault file or folder into `targetDir` while pre-validating source existence,
 * symlink status, and size bounds before any destructive overwrite deletion.
 * @param {VaultTransferEntryOptions} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultEntryWithPolicy(options) {
    const {
        caseInsensitive,
        conflictPolicy,
        entry,
        filesApi,
        projection,
        pruneRecentPath,
        targetDir,
        targetIndex,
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

    const existing = findTargetCollision(entry.name, targetIndex, caseInsensitive);
    let targetName = entry.name;
    if (existing !== null) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetIndex.siblingsLower, {
                alreadyLowercaseSet: true,
            });
        }
    }

    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destinationPath)) {
        throw createCodedError("Target file path is invalid.", "invalid_path");
    }
    if (conflictPolicy === "overwrite" && areVaultPathsEqual(destinationPath, entry.path, caseInsensitive)) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }

    const sourceEntry = findProjectionEntry(projection, entry.path, caseInsensitive);
    if (entry.isSymlink || sourceEntry?.isSymlink) {
        throw createCodedError("Symlinks cannot be copied in Vault mode.", "invalid_path");
    }
    if (existing !== null && conflictPolicy === "overwrite" && (sourceEntry === null || sourceEntry.isDir)) {
        throw createCodedError("Source file does not exist.", "not_found");
    }
    const effectiveSizeBytes = Math.max(
        readFiniteNonNegativeSize(entry.sizeBytes),
        readFiniteNonNegativeSize(sourceEntry?.sizeBytes)
    );

    /** @type {string | null} */
    let decodedPayload = null;
    if (hasNativeCopy) {
        const sourceIsNom = Boolean(entry.isNom || sourceEntry?.isNom) || entry.path.toLowerCase().endsWith(".nom");
        const targetIsNom = destinationPath.toLowerCase().endsWith(".nom");
        if (sourceIsNom !== targetIsNom) {
            throw createCodedError("Target file extension must match .nom document type.", "invalid_path");
        }
        if (!sourceIsNom && effectiveSizeBytes > MAX_VAULT_NATIVE_COPY_BYTES) {
            throw createCodedError(
                "Copying files larger than 32 MiB requires Stratomicon system_fs:write support.",
                "file_too_large"
            );
        }
    } else {
        if (destinationPath.toLowerCase().endsWith(".nom")) {
            throw createCodedError(
                "Copying .nom documents requires Stratomicon copyVaultFile or system_fs:write support.",
                "unsupported_nom_copy"
            );
        }
        if (effectiveSizeBytes > MAX_VAULT_TEXT_COPY_BYTES) {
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
        !areVaultPathsEqual(existing.path, entry.path, caseInsensitive)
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
            removeTargetIndexEntry(targetIndex, existing);
        }
    }

    if (hasNativeCopy) {
        await filesApi.copyVaultFile(entry.path, destinationPath);
    } else if (overwriteViaRawSave) {
        await transport.saveRawTextFile(destinationPath, /** @type {string} */ (decodedPayload), null);
    } else {
        await writeVaultTextCopy(destinationPath, /** @type {string} */ (decodedPayload), filesApi, transport);
    }
    addTargetIndexEntry(targetIndex, { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Recursively copies one vault folder via `context.files.copyFolder` while enforcing self-target,
 * source existence, symlink, and subtree size/count bounds prior to destructive overwrite deletion.
 * @param {VaultTransferEntryOptions} options Copy operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function copyVaultFolderWithPolicy(options) {
    const {
        caseInsensitive,
        conflictPolicy,
        entry,
        filesApi,
        projection,
        pruneRecentPath,
        targetDir,
        targetIndex,
        transport,
    } = options;
    if (isVaultSelfTarget(entry.path, targetDir, caseInsensitive)) {
        throw createCodedError("Cannot copy a folder into itself.", "self_target");
    }
    if (typeof filesApi?.copyFolder !== "function") {
        throw createCodedError(
            "Copying folders requires Stratomicon copyFolder or system_fs:write support.",
            "unsupported_folder_copy"
        );
    }
    const existing = findTargetCollision(entry.name, targetIndex, caseInsensitive);
    let targetName = entry.name;
    if (existing !== null) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetIndex.siblingsLower, {
                alreadyLowercaseSet: true,
            });
        }
    }
    const destinationPath = joinDirectoryPath(targetDir, targetName, "vault");
    if (!isSafeVaultRelativePath(destinationPath)) {
        throw createCodedError("Target folder path is invalid.", "invalid_path");
    }
    if (conflictPolicy === "overwrite" && areVaultPathsEqual(destinationPath, entry.path, caseInsensitive)) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }

    const sourceEntry = findProjectionEntry(projection, entry.path, caseInsensitive);
    if (entry.isSymlink || sourceEntry?.isSymlink) {
        throw createCodedError("Symlinks cannot be copied in Vault mode.", "invalid_path");
    }
    if (sourceEntry === null || !sourceEntry.isDir) {
        throw createCodedError("Source folder does not exist.", "not_found");
    }
    validateVaultFolderCopyBounds(projection, sourceEntry.path);

    if (
        existing !== null &&
        conflictPolicy === "overwrite" &&
        !areVaultPathsEqual(existing.path, entry.path, caseInsensitive)
    ) {
        await deleteSingleVaultEntry(existing, filesApi, transport);
        await pruneRecentPath(existing.path, existing.isDir);
        removeTargetIndexEntry(targetIndex, existing);
    }
    await filesApi.copyFolder(entry.path, destinationPath);
    addTargetIndexEntry(targetIndex, { ...entry, name: targetName, path: destinationPath });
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
 * Looks up `entryPath` in `projection` preferring exact match first and folding case only on Windows.
 * @param {import("./fs_adapter_vault_projection.js").VaultProjection} projection Active vault projection.
 * @param {string} entryPath Candidate vault-relative path.
 * @param {boolean} caseInsensitive True on Windows.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
function findProjectionEntry(projection, entryPath, caseInsensitive) {
    const exact = projection.entryByPath.get(entryPath);
    if (exact) {
        return exact;
    }
    return caseInsensitive ? projection.entryByLowerPath.get(entryPath.toLowerCase()) ?? null : null;
}

/**
 * Finds an existing colliding child in `targetIndex` (exact match first on Linux, case-folded on Windows).
 * @param {string} candidateName Candidate child name.
 * @param {VaultTargetChildIndex} targetIndex Target directory child index.
 * @param {boolean} caseInsensitive True on Windows.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
function findTargetCollision(candidateName, targetIndex, caseInsensitive) {
    const exact = targetIndex.byExactName.get(candidateName);
    if (exact) {
        return exact;
    }
    return caseInsensitive ? targetIndex.byLowerName.get(candidateName.toLowerCase()) ?? null : null;
}

/**
 * Returns true when `targetDir` equals `sourceDirPath` or resides inside it under platform case rules.
 * @param {string} sourceDirPath Source folder vault-relative path.
 * @param {string} targetDir Destination directory vault-relative path.
 * @param {boolean} caseInsensitive True on Windows.
 * @returns {boolean}
 */
function isVaultSelfTarget(sourceDirPath, targetDir, caseInsensitive) {
    if (caseInsensitive) {
        const lowerSource = sourceDirPath.toLowerCase();
        const lowerTargetDir = targetDir.toLowerCase();
        return lowerTargetDir === lowerSource || lowerTargetDir.startsWith(`${lowerSource}/`);
    }
    return targetDir === sourceDirPath || targetDir.startsWith(`${sourceDirPath}/`);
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
 * Moves one vault file or folder into `targetDir` while honoring `conflictPolicy`, platform
 * case sensitivity, and verifying capabilities before destructive overwrite deletion.
 * @param {VaultTransferEntryOptions} options Move operation arguments.
 * @returns {Promise<SystemFsBatchOutcome>}
 */
async function moveVaultEntryWithPolicy(options) {
    const {
        caseInsensitive,
        conflictPolicy,
        entry,
        filesApi,
        pruneRecentPath,
        targetDir,
        targetIndex,
        transport,
    } = options;
    assertValidVaultSourceEntry(entry);
    const directPath = joinDirectoryPath(targetDir, entry.name, "vault");
    if (!isSafeVaultRelativePath(directPath)) {
        throw createCodedError("Target path is invalid.", "invalid_path");
    }
    if (entry.isDir && isVaultSelfTarget(entry.path, targetDir, caseInsensitive)) {
        throw createCodedError("Cannot move a folder into itself.", "self_target");
    }
    if (areVaultPathsEqual(directPath, entry.path, caseInsensitive)) {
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

    const existing = findTargetCollision(entry.name, targetIndex, caseInsensitive);
    let targetName = entry.name;
    if (existing !== null && !areVaultPathsEqual(existing.path, entry.path, caseInsensitive)) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetIndex.siblingsLower, {
                alreadyLowercaseSet: true,
            });
        } else if (conflictPolicy === "overwrite") {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            await pruneRecentPath(existing.path, existing.isDir);
            removeTargetIndexEntry(targetIndex, existing);
        }
    }

    const destinationPath = await moveSingleVaultEntry(entry, targetDir, targetName, filesApi);
    await pruneRecentPath(entry.path, Boolean(entry.isDir));
    addTargetIndexEntry(targetIndex, { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
}

/**
 * Returns `value` when it is a finite non-negative number, or `0` otherwise.
 * @param {unknown} value Candidate byte size.
 * @returns {number}
 */
function readFiniteNonNegativeSize(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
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
 * Removes a deleted entry from `targetIndex`, preserving any other case-variant exact siblings.
 * @param {VaultTargetChildIndex} targetIndex Mutable target directory index.
 * @param {import("./fs_adapter.js").ExplorerEntry} existing Deleted entry.
 */
function removeTargetIndexEntry(targetIndex, existing) {
    targetIndex.byExactName.delete(existing.name);
    const lowerName = existing.name.toLowerCase();
    if (targetIndex.byLowerName.get(lowerName) === existing) {
        let replacement = null;
        for (const [siblingName, siblingEntry] of targetIndex.byExactName) {
            if (siblingName.toLowerCase() === lowerName) {
                replacement = siblingEntry;
                break;
            }
        }
        if (replacement !== null) {
            targetIndex.byLowerName.set(lowerName, replacement);
        } else {
            targetIndex.byLowerName.delete(lowerName);
            targetIndex.siblingsLower.delete(lowerName);
        }
    }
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
 * Verifies a source folder subtree satisfies Stratomicon Core `copy_folder` file-count, byte-size,
 * depth, and non-symlink invariants prior to overwriting an existing destination folder.
 * @param {import("./fs_adapter_vault_projection.js").VaultProjection} projection Active vault projection.
 * @param {string} rootFolderPath Source folder vault-relative path.
 */
function validateVaultFolderCopyBounds(projection, rootFolderPath) {
    /** @type {Array<{ depth: number, path: string }>} */
    const stack = [{ depth: 0, path: rootFolderPath }];
    const visited = new Set([rootFolderPath]);
    let fileCount = 0;
    let totalBytes = 0;

    while (stack.length > 0) {
        const current = /** @type {{ depth: number, path: string }} */ (stack.pop());
        if (current.depth > MAX_VAULT_FOLDER_COPY_DEPTH) {
            throw createCodedError(
                "Folder nesting exceeds the maximum depth supported by Vault folder copy.",
                "file_too_large"
            );
        }
        for (const child of projection.childrenByDir.get(current.path) ?? []) {
            if (child.isSymlink) {
                throw createCodedError("Symlinks cannot be copied in Vault mode.", "invalid_path");
            }
            if (child.isDir) {
                if (!visited.has(child.path)) {
                    visited.add(child.path);
                    stack.push({ depth: current.depth + 1, path: child.path });
                }
                continue;
            }
            fileCount += 1;
            totalBytes += readFiniteNonNegativeSize(child.sizeBytes);
            if (fileCount > MAX_VAULT_FOLDER_COPY_FILES || totalBytes > MAX_VAULT_FOLDER_COPY_BYTES) {
                throw createCodedError(
                    "Folder exceeds Vault copy limits (5,000 files or 256 MiB).",
                    "file_too_large"
                );
            }
        }
    }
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
 *   byExactName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   byLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   siblingsLower: Set<string>,
 * }} VaultTargetChildIndex
 */

/**
 * @typedef {{
 *   caseInsensitive: boolean,
 *   conflictPolicy: "fail" | "overwrite" | "rename" | "skip",
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   filesApi: Readonly<PluginFilesApi> | undefined,
 *   projection: import("./fs_adapter_vault_projection.js").VaultProjection,
 *   pruneRecentPath: (path: string, isDir?: boolean) => Promise<void> | void,
 *   targetDir: string,
 *   targetIndex: VaultTargetChildIndex,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} VaultTransferEntryOptions
 */
