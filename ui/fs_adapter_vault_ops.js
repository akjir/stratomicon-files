// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Vault v1 fallback file/folder mutation operations (`copy`, `move`, `delete`, and conflict-policy
 * batch orchestration) extracted from `fs_adapter_vault.js` for clear responsibility separation.
 */

import {
    buildUniqueCopyName,
    isSafeVaultRelativePath,
    joinDirectoryPath,
} from "./file_browser_model.js";

const UTF8_DECODER_FATAL = new TextDecoder("utf-8", { fatal: true });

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
    if (entry.documentId && typeof transport?.deleteDocument === "function") {
        await transport.deleteDocument(entry.documentId);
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
 *   loadProjection: (includeHidden: boolean) => Promise<import("./fs_adapter_vault.js").VaultProjection>,
 *   mode: "copy" | "move",
 *   options?: { conflictPolicy?: string },
 *   pruneRecentPath: (path: string, isDir?: boolean) => void,
 *   targetDir: string,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} params Batch transfer parameters.
 * @returns {Promise<import("./fs_adapter.js").TransferBatchResult>}
 */
export async function runVaultTransferBatch(params) {
    const { entries, filesApi, loadProjection, mode, options, pruneRecentPath, targetDir, transport } = params;
    if (targetDir !== "" && !isSafeVaultRelativePath(targetDir)) {
        throw new Error("Invalid target folder path.");
    }
    const conflictPolicy = normalizeVaultConflictPolicy(options?.conflictPolicy);
    const projection = await loadProjection(true);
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
            outcomes.push(outcome);
            classifyBatchOutcome(outcome, succeeded, skipped, failed);
        } catch (error) {
            const failedOutcome = buildVaultErrorOutcome(entry?.path, error);
            outcomes.push(failedOutcome);
            failed.push(failedOutcome);
        }
    }
    return { failed, outcomes, skipped, succeeded };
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
 * Converts a caught vault per-entry error into a structured `SystemFsBatchOutcome` failure record.
 * @param {unknown} sourcePath Source entry path.
 * @param {unknown} error Caught exception.
 * @returns {SystemFsBatchOutcome}
 */
function buildVaultErrorOutcome(sourcePath, error) {
    const record = error && typeof error === "object" ? /** @type {{ code?: unknown }} */ (error) : null;
    const errorCode =
        typeof record?.code === "string" && record.code.length > 0 ? record.code : "operation_failed";
    return {
        destinationPath: null,
        errorCode,
        sourcePath: typeof sourcePath === "string" ? sourcePath : "",
        status: "error",
    };
}

/**
 * Appends a normalized batch outcome into its matching bucket array.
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
    const hasTextCopy =
        typeof transport?.readVaultFileBase64 === "function" &&
        (typeof filesApi?.createRawTextFile === "function" ||
            typeof transport?.createRawTextFile === "function" ||
            typeof transport?.saveRawTextFile === "function");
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
    if (conflictPolicy === "overwrite" && destinationPath === entry.path) {
        return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }

    /** @type {string | null} */
    let decodedPayload = null;
    if (!hasNativeCopy) {
        decodedPayload = await readValidatedVaultTextPayload(entry.path, transport);
    }
    if (existing !== null && conflictPolicy === "overwrite" && existing.path !== entry.path) {
        const usesRawSaveOnly = !existing.isDir && !hasNativeCopy && existing.path === destinationPath;
        if (!usesRawSaveOnly) {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            pruneRecentPath(existing.path, existing.isDir);
        }
    }

    if (hasNativeCopy) {
        await filesApi.copyVaultFile(entry.path, destinationPath);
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
        pruneRecentPath(existing.path, existing.isDir);
    }
    await filesApi.copyFolder(entry.path, destinationPath);
    targetSiblings.add(targetName.toLowerCase());
    targetByLowerName.set(targetName.toLowerCase(), { ...entry, name: targetName, path: destinationPath });
    return { destinationPath, errorCode: null, sourcePath: entry.path, status: "ok" };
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
 * Creates a standard `Error` instance annotated with a structured `code` string.
 * @param {string} message Human-readable error message.
 * @param {string} code Structured error code.
 * @returns {Error & { code: string }}
 */
function createCodedError(message, code) {
    return Object.assign(new Error(message), { code });
}

/**
 * Decodes a Base64 string to UTF-8 text when valid and NUL-free, or returns `null` for binary data.
 * @param {string} base64Text Base64 payload.
 * @returns {string | null}
 */
function decodeBase64ToUtf8IfText(base64Text) {
    try {
        const binaryString = globalThis.atob(base64Text);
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
    if (directPath === entry.path) {
        return { destinationPath: directPath, errorCode: null, sourcePath: entry.path, status: "ok" };
    }
    if (entry.isDir && (targetDir === entry.path || targetDir.startsWith(`${entry.path}/`))) {
        throw createCodedError("Cannot move a folder into itself.", "self_target");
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
    if (existing !== null && existing.path !== entry.path) {
        const earlyOutcome = resolveEarlyConflictOutcome(conflictPolicy, entry.path);
        if (earlyOutcome !== null) {
            return earlyOutcome;
        }
        if (conflictPolicy === "rename") {
            targetName = buildUniqueCopyName(entry.name, targetSiblings, { alreadyLowercaseSet: true });
        } else if (conflictPolicy === "overwrite") {
            await deleteSingleVaultEntry(existing, filesApi, transport);
            pruneRecentPath(existing.path, existing.isDir);
        }
    }

    const destinationPath = await moveSingleVaultEntry(entry, targetDir, targetName, filesApi);
    pruneRecentPath(entry.path, Boolean(entry.isDir));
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
    const decoded = decodeBase64ToUtf8IfText(binary.bytesBase64);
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
        await transport.saveRawTextFile(targetPath, content);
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
 *   pruneRecentPath: (path: string, isDir?: boolean) => void,
 *   targetByLowerName: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   targetDir: string,
 *   targetSiblings: Set<string>,
 *   transport: Readonly<ScopedPluginTransport>,
 * }} VaultTransferEntryOptions
 */
