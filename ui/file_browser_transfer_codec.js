// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure shared transfer (`STRAT-PLUGIN-024`) and clipboard (`STRAT-PLUGIN-025`) codecs for
 * `stratomicon-files`: strict absolute system-path guards, dual System-FS / Vault entry
 * projection, clipboard spec builders, incoming candidate validation, bounded chunked
 * `statPath` hydration, `O(N)` UTF-8 byte accounting, and folder-copy capability checks.
 */

import {
    extractBasename,
    isSafeVaultRelativePath,
    isStrictAbsoluteSystemPath,
    normalizePathCompareKey,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_model.js";
import { buildStubEntry } from "./file_browser_transfer.js";

const MAX_CLIPBOARD_TEXT_CHARS = 262_144;
const MAX_CLIPBOARD_META_BYTES = 24_000;
const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

export const CLIPBOARD_MIME_NOM_ENTITIES = "stratomicon/nom-entities";
export const CLIPBOARD_MIME_TEXT = "text/plain";
export const DEFAULT_STAT_CONCURRENCY = 8;
export const MAX_TRANSFER_CANDIDATES = 256;
export const TRANSFER_MIME_SYSTEM_FS = "stratomicon/system-fs-entries";
export const TRANSFER_MIME_VAULT_FILES = "stratomicon/vault-files";

export { isStrictAbsoluteSystemPath };

/**
 * Builds a validated `ClipboardWriteSpec` and filtered entry list for `entries` and `effect`.
 * Offers both `stratomicon/system-fs-entries` and `stratomicon/vault-files` when all Desktop
 * System-FS entries are regular non-symlink paths inside `state.activeVaultPath` so `app-docs`
 * accepts them for file operations and `Paste as` actions.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {ClipboardEffect} effect Clipboard effect (`"copy"` or `"cut"`).
 * @returns {{ entries: Array<import("./fs_adapter.js").ExplorerEntry>, spec: ClipboardWriteSpec } | null}
 */
export function buildClipboardWriteSpec(state, entries, effect) {
    const cleanEntries = filterClipboardEntriesForEffect(entries, state.capabilities, effect);
    if (cleanEntries.length === 0) {
        return null;
    }
    const mode = state.capabilities.mode;
    const { dataByType, types } =
        mode === "system"
            ? buildSystemClipboardPayloads(state, cleanEntries)
            : buildVaultClipboardPayloads(cleanEntries);
    if (types.length === 0) {
        return null;
    }
    const plainText = joinBoundedPlainTextPaths(cleanEntries);
    if (plainText.length > 0) {
        dataByType[CLIPBOARD_MIME_TEXT] = plainText;
        types.push(CLIPBOARD_MIME_TEXT);
    }
    const allDirs = cleanEntries.every((entry) => entry.isDir);
    const hasFolders = cleanEntries.some((entry) => entry.isDir);
    /** @type {ClipboardWriteSpec} */
    const spec = {
        dataByType,
        effect,
        hints: { hasFolders, mode },
        preview: {
            count: cleanEntries.length,
            icon: allDirs ? "folder" : cleanEntries.length === 1 ? "file" : "files",
            label: cleanEntries.length === 1 ? cleanEntries[0].name : `${cleanEntries.length} items`,
        },
        samePluginMeta: buildBoundedClipboardMeta(cleanEntries, mode),
        types,
    };
    return { entries: cleanEntries, spec };
}

/**
 * Synchronously checks whether a metadata-only `ClipboardInfo` snapshot can be pasted into `state`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<ClipboardInfo> | null | undefined} info Active host clipboard info.
 * @returns {boolean}
 */
export function canPasteFromClipboardInfo(state, info) {
    if (!info || !info.hasContent || !Array.isArray(info.types) || info.types.length === 0) {
        return false;
    }
    const capabilities = state.capabilities;
    const isCut = info.effect === "cut";
    const hasFolders = Boolean(info.hints?.hasFolders || info.hints?.hasDirectories);
    if (capabilities.mode === "system") {
        const hasSystemEntries = info.types.includes(TRANSFER_MIME_SYSTEM_FS);
        const hasBridgeableVaultEntries =
            info.types.includes(TRANSFER_MIME_VAULT_FILES) && isStrictAbsoluteSystemPath(state.activeVaultPath);
        if (!hasSystemEntries && !hasBridgeableVaultEntries) {
            return false;
        }
    } else if (!info.types.includes(TRANSFER_MIME_VAULT_FILES)) {
        return false;
    }
    return isCut
        ? capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder)
        : capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
}

/**
 * Extracts deduplicated, security-validated candidate entry descriptors from an untrusted transfer
 * or clipboard payload array, rejecting tilde shorthands and bounding output to `maxCandidates`.
 * @param {ReadonlyArray<unknown>} rawItems Untrusted payload entry objects.
 * @param {CandidateCollectionOptions} options Validation and path-resolution options.
 * @returns {Array<ValidatedTransferCandidate>}
 */
export function collectValidatedTransferCandidates(rawItems, options) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        return [];
    }
    const maxCandidates =
        Number.isInteger(options.maxCandidates) && options.maxCandidates > 0
            ? options.maxCandidates
            : MAX_TRANSFER_CANDIDATES;
    const seen = new Set();
    /** @type {Array<ValidatedTransferCandidate>} */
    const candidates = [];
    for (const rawItem of rawItems) {
        if (candidates.length >= maxCandidates) {
            break;
        }
        if (!rawItem || typeof rawItem !== "object") {
            continue;
        }
        const record = /** @type {Record<string, unknown>} */ (rawItem);
        const resolvedPath = resolveIncomingCandidatePath(record, options);
        if (!resolvedPath) {
            continue;
        }
        const compareKey = normalizePathCompareKey(resolvedPath, options.mode);
        if (seen.has(compareKey)) {
            continue;
        }
        seen.add(compareKey);
        const name = extractBasename(resolvedPath);
        if (name.length === 0) {
            continue;
        }
        candidates.push({
            entityId: typeof record.entityId === "string" && record.entityId.length > 0 ? record.entityId : null,
            isDir: record.isDir === true || record.kind === "folder",
            name,
            path: resolvedPath,
        });
    }
    return candidates;
}

/**
 * Hydrates validated candidate descriptors via bounded `adapter.statPath` chunks, falling back to
 * `buildStubEntry` when statting fails or returns `null`, and checking `lifecycleSignal.aborted`
 * before and after every `Promise.all` chunk.
 * @param {Pick<import("./fs_adapter.js").ExplorerFsAdapter, "statPath">} adapter Active FS adapter.
 * @param {ReadonlyArray<ValidatedTransferCandidate>} candidates Validated candidate descriptors.
 * @param {AbortSignal} lifecycleSignal Window lifecycle abort signal.
 * @param {{ chunkSize?: number, rejectTrashed?: boolean, returnNullOnAbort?: boolean }} [options] Hydration options.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry> | null>}
 */
export async function hydrateTransferCandidates(adapter, candidates, lifecycleSignal, options = {}) {
    const returnNullOnAbort = options.returnNullOnAbort === true;
    if (lifecycleSignal.aborted) {
        return returnNullOnAbort ? null : [];
    }
    if (!Array.isArray(candidates) || candidates.length === 0) {
        return [];
    }
    const chunkSize =
        Number.isInteger(options.chunkSize) && options.chunkSize > 0
            ? options.chunkSize
            : DEFAULT_STAT_CONCURRENCY;
    const rejectTrashed = options.rejectTrashed !== false;
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const resolved = [];
    for (let offset = 0; offset < candidates.length; offset += chunkSize) {
        if (lifecycleSignal.aborted) {
            return returnNullOnAbort ? null : [];
        }
        const chunk = candidates.slice(offset, offset + chunkSize);
        const batch = await Promise.all(
            chunk.map((candidate) => hydrateSingleCandidate(adapter, candidate, rejectTrashed))
        );
        if (lifecycleSignal.aborted) {
            return returnNullOnAbort ? null : [];
        }
        for (const item of batch) {
            if (item) {
                resolved.push(item);
            }
        }
    }
    return resolved;
}

/**
 * Returns true when `candidatePath` is a valid path for transfer/clipboard operations in `mode`,
 * enforcing strict absolute paths (rejecting `~` shorthands) in Desktop System-FS mode.
 * @param {unknown} candidatePath Candidate entry path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {boolean}
 */
export function isSafeTransferEntryPath(candidatePath, mode) {
    return mode === "system"
        ? isStrictAbsoluteSystemPath(candidatePath)
        : isSafeVaultRelativePath(candidatePath);
}

/**
 * Measures the UTF-8 byte length of a JSON-serialized value for incremental `O(N)` payload bounding.
 * @param {unknown} value JSON-serializable value.
 * @returns {number}
 */
export function measureUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== "string") {
        return 0;
    }
    return UTF8_ENCODER ? UTF8_ENCODER.encode(encoded).byteLength : encoded.length * 3;
}

/**
 * Projects Desktop System-FS entries into validated vault-relative paths when contained inside
 * `activeVaultPath`, excluding symlinks, dotfiles, and out-of-vault paths.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated Desktop entries.
 * @param {unknown} activeVaultPath Active Stratomicon vault root path.
 * @returns {{ allInVault: boolean, relativePaths: Array<string | null> }}
 */
export function projectSystemEntriesToVault(entries, activeVaultPath) {
    const vaultPath = isStrictAbsoluteSystemPath(activeVaultPath) ? /** @type {string} */ (activeVaultPath) : "";
    /** @type {Array<string | null>} */
    const relativePaths = [];
    let allInVault = vaultPath.length > 0 && entries.length > 0;
    for (const entry of entries) {
        const relativePath =
            vaultPath.length > 0 && !entry.isSymlink
                ? resolveVaultRelativePathFromSystemPath(entry.path, vaultPath)
                : null;
        if (relativePath === null) {
            allInVault = false;
        }
        relativePaths.push(relativePath);
    }
    return { allInVault, relativePaths };
}

/**
 * Resolves whether the host exposes `STRAT-PLUGIN-025` `shell.clipboard` and whether `clipboard:read`
 * and `clipboard:write` are approved for this plugin.
 * @param {Partial<ShellPluginContext> | null | undefined} context Plugin activation context.
 * @returns {{ canRead: boolean, canWrite: boolean, hostManaged: boolean }}
 */
export function resolveClipboardCapabilities(context) {
    const shellClipboard = context?.shell?.clipboard ?? null;
    const hasHostClipboard =
        shellClipboard !== null &&
        typeof shellClipboard.getInfo === "function" &&
        typeof shellClipboard.read === "function" &&
        typeof shellClipboard.write === "function";
    if (!hasHostClipboard) {
        return { canRead: true, canWrite: true, hostManaged: false };
    }
    const plugin = context?.plugin ?? null;
    if (plugin?.origin === "external" && Array.isArray(plugin.approvedHostPermissions)) {
        const declared = Array.isArray(plugin.permissions) ? plugin.permissions : [];
        const approved = plugin.approvedHostPermissions;
        return {
            canRead: declared.includes("clipboard:read") && approved.includes("clipboard:read"),
            canWrite: declared.includes("clipboard:write") && approved.includes("clipboard:write"),
            hostManaged: true,
        };
    }
    return { canRead: true, canWrite: true, hostManaged: true };
}

/**
 * Validates, maps, and stats incoming `ClipboardReadResult` entries in bounded chunks.
 * @param {Pick<import("./fs_adapter.js").ExplorerFsAdapter, "statPath">} adapter Active FS adapter.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<ClipboardReadResult> | null | undefined} payload Authorized clipboard payload.
 * @param {AbortSignal} lifecycleSignal Window abort signal.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
export async function resolveClipboardPayloadEntries(adapter, state, payload, lifecycleSignal) {
    if (!payload || typeof payload !== "object") {
        return [];
    }
    const dataByType = payload.dataByType && typeof payload.dataByType === "object" ? payload.dataByType : {};
    const sysEntries = Array.isArray(dataByType[TRANSFER_MIME_SYSTEM_FS]?.entries)
        ? dataByType[TRANSFER_MIME_SYSTEM_FS].entries
        : null;
    const vaultEntries = Array.isArray(dataByType[TRANSFER_MIME_VAULT_FILES]?.entries)
        ? dataByType[TRANSFER_MIME_VAULT_FILES].entries
        : null;
    const useSystemSource = state.capabilities.mode === "system" && sysEntries !== null && sysEntries.length > 0;
    const rawList = useSystemSource ? sysEntries : vaultEntries;
    if (!Array.isArray(rawList) || rawList.length === 0) {
        return [];
    }
    const candidates = collectValidatedTransferCandidates(rawList, {
        activeVaultPath: state.activeVaultPath,
        allowSystemPath: useSystemSource,
        allowVaultPath: !useSystemSource,
        allowVaultPathFallback: false,
        maxCandidates: MAX_TRANSFER_CANDIDATES,
        mode: state.capabilities.mode,
        pathSeparator: state.capabilities.pathSeparator,
    });
    const hydrated = await hydrateTransferCandidates(adapter, candidates, lifecycleSignal);
    return hydrated ?? [];
}

/**
 * Resolves one validated path in the active backend path space from an untrusted record,
 * strictly rejecting `~`, `~/...`, and `~\...` tilde shorthands in Desktop System-FS mode.
 * @param {Record<string, unknown>} record Untrusted payload entry object.
 * @param {CandidateResolutionOptions} options Active backend mode and vault-bridge options.
 * @returns {string | null}
 */
export function resolveIncomingCandidatePath(record, options) {
    if (options.mode === "vault") {
        const candidate =
            typeof record.relativePath === "string"
                ? record.relativePath
                : options.allowVaultPathFallback === true && typeof record.path === "string"
                  ? record.path
                  : "";
        return isSafeVaultRelativePath(candidate) ? candidate : null;
    }
    if (
        options.allowSystemPath &&
        typeof record.path === "string" &&
        isStrictAbsoluteSystemPath(record.path)
    ) {
        return record.path;
    }
    if (
        options.allowVaultPath &&
        typeof record.relativePath === "string" &&
        isSafeVaultRelativePath(record.relativePath) &&
        isStrictAbsoluteSystemPath(options.activeVaultPath)
    ) {
        return resolveSystemPathFromVaultRelativePath(
            record.relativePath,
            options.activeVaultPath,
            options.pathSeparator
        );
    }
    return null;
}

/**
 * Validates and bounds sibling-window cut path lists for `.sf-item-cut` visual dimming,
 * strictly rejecting tilde shorthands in Desktop System-FS mode.
 * @param {ReadonlyArray<unknown>} rawPaths Untrusted sibling path array.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<string>}
 */
export function sanitizeSiblingCutPaths(rawPaths, mode) {
    /** @type {Array<string>} */
    const valid = [];
    const seen = new Set();
    for (const candidate of rawPaths) {
        if (valid.length >= MAX_TRANSFER_CANDIDATES) {
            break;
        }
        if (typeof candidate !== "string" || !isSafeTransferEntryPath(candidate, mode)) {
            continue;
        }
        const key = normalizePathCompareKey(candidate, mode);
        if (!seen.has(key)) {
            seen.add(key);
            valid.push(candidate);
        }
    }
    return valid;
}

/**
 * Returns true when `capabilities` supports copying directories (falling back to non-vault default
 * for legacy mocks without an explicit `canCopyFolder` boolean).
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {boolean}
 */
export function supportsFolderCopy(capabilities) {
    return typeof capabilities.canCopyFolder === "boolean"
        ? capabilities.canCopyFolder
        : capabilities.mode !== "vault";
}

/**
 * Builds a UTF-8 byte-bounded `samePluginMeta` object holding `{ mode, paths }` in `O(N)` time.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {{ mode: "system" | "vault", paths: Array<string> }}
 */
function buildBoundedClipboardMeta(entries, mode) {
    let usedBytes = measureUtf8Bytes({ mode, paths: [] });
    /** @type {Array<string>} */
    const paths = [];
    for (const entry of entries) {
        const nextBytes = usedBytes + (paths.length > 0 ? 1 : 0) + measureUtf8Bytes(entry.path);
        if (nextBytes > MAX_CLIPBOARD_META_BYTES) {
            break;
        }
        paths.push(entry.path);
        usedBytes = nextBytes;
    }
    return { mode, paths };
}

/**
 * Builds Desktop System-FS clipboard representations, adding dual `stratomicon/vault-files` when
 * every entry is a non-symlink regular entry contained inside `state.activeVaultPath`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated entries.
 * @returns {{ dataByType: Record<string, unknown>, types: Array<string> }}
 */
function buildSystemClipboardPayloads(state, entries) {
    const systemEntries = entries.map((entry) => ({
        isDir: Boolean(entry.isDir),
        mimeType: entry.mimeType || null,
        name: entry.name,
        path: entry.path,
    }));
    /** @type {Record<string, unknown>} */
    const dataByType = {
        [TRANSFER_MIME_SYSTEM_FS]: { entries: systemEntries },
    };
    const types = [TRANSFER_MIME_SYSTEM_FS];
    const { allInVault, relativePaths } = projectSystemEntriesToVault(entries, state.activeVaultPath);
    if (allInVault) {
        dataByType[TRANSFER_MIME_VAULT_FILES] = {
            entries: entries.map((entry, index) => ({
                entityDirective: null,
                entityId: entry.documentId || null,
                isDir: Boolean(entry.isDir),
                mimeType: entry.mimeType || null,
                name: entry.name,
                relativePath: relativePaths[index],
            })),
        };
        types.push(TRANSFER_MIME_VAULT_FILES);
    }
    return { dataByType, types };
}

/**
 * Builds Vault fallback clipboard representations (`stratomicon/vault-files` + optional `.nom` entities).
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated entries.
 * @returns {{ dataByType: Record<string, unknown>, types: Array<string> }}
 */
function buildVaultClipboardPayloads(entries) {
    const vaultEntries = entries.map((entry) => ({
        entityDirective: null,
        entityId: entry.documentId || null,
        isDir: Boolean(entry.isDir),
        mimeType: entry.mimeType || null,
        name: entry.name,
        relativePath: entry.path,
    }));
    /** @type {Record<string, unknown>} */
    const dataByType = {
        [TRANSFER_MIME_VAULT_FILES]: { entries: vaultEntries },
    };
    const types = [TRANSFER_MIME_VAULT_FILES];
    const nomEntities = [];
    for (const entry of entries) {
        if (!entry.isDir && typeof entry.documentId === "string" && entry.documentId.length > 0) {
            nomEntities.push({
                directive: null,
                entityId: entry.documentId,
                relativePath: entry.path,
                title: entry.name.replace(/\.nom$/i, "") || entry.name,
            });
        }
    }
    if (nomEntities.length > 0) {
        dataByType[CLIPBOARD_MIME_NOM_ENTITIES] = { entities: nomEntities };
        types.push(CLIPBOARD_MIME_NOM_ENTITIES);
    }
    return { dataByType, types };
}

/**
 * Filters entries eligible for Copy or Cut under active adapter capabilities and caps at `MAX_TRANSFER_CANDIDATES`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {ClipboardEffect} effect Clipboard effect.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
function filterClipboardEntriesForEffect(entries, capabilities, effect) {
    if (effect === "copy" && !capabilities.canCopy) {
        return [];
    }
    if (effect === "cut" && !capabilities.canWrite) {
        return [];
    }
    const allowFolders = effect === "cut" ? capabilities.canMoveFolder : supportsFolderCopy(capabilities);
    const mode = capabilities.mode;
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const valid = [];
    const seen = new Set();
    for (const entry of entries ?? []) {
        if (valid.length >= MAX_TRANSFER_CANDIDATES) {
            break;
        }
        if (!entry || entry.trashId !== null || (entry.isDir && !allowFolders)) {
            continue;
        }
        if (!isSafeTransferEntryPath(entry.path, mode)) {
            continue;
        }
        const key = normalizePathCompareKey(entry.path, mode);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        valid.push(entry);
    }
    return valid;
}

/**
 * Stats a single validated candidate or builds a safe fallback stub entry.
 * @param {Pick<import("./fs_adapter.js").ExplorerFsAdapter, "statPath">} adapter Active FS adapter.
 * @param {ValidatedTransferCandidate} candidate Validated candidate descriptor.
 * @param {boolean} rejectTrashed When true, trashed stat hits fall back to a stub entry.
 * @returns {Promise<import("./fs_adapter.js").ExplorerEntry>}
 */
async function hydrateSingleCandidate(adapter, candidate, rejectTrashed) {
    const statted = await adapter.statPath(candidate.path).catch(() => null);
    if (statted && (!rejectTrashed || statted.trashId === null)) {
        return statted;
    }
    const stub = buildStubEntry(
        candidate.path,
        candidate.name || extractBasename(candidate.path) || candidate.path,
        Boolean(candidate.isDir)
    );
    if (candidate.entityId) {
        stub.documentId = candidate.entityId;
    }
    return stub;
}

/**
 * Joins entry paths into a bounded NUL-free plain-text fallback string.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated entries.
 * @returns {string}
 */
function joinBoundedPlainTextPaths(entries) {
    /** @type {Array<string>} */
    const lines = [];
    let length = 0;
    for (const entry of entries) {
        if (typeof entry.path !== "string" || entry.path.length === 0 || entry.path.includes("\u0000")) {
            continue;
        }
        const nextLength = lines.length === 0 ? entry.path.length : length + 1 + entry.path.length;
        if (nextLength > MAX_CLIPBOARD_TEXT_CHARS) {
            break;
        }
        lines.push(entry.path);
        length = nextLength;
    }
    return lines.join("\n");
}

/**
 * @typedef {{
 *   activeVaultPath: string | null | undefined,
 *   allowSystemPath: boolean,
 *   allowVaultPath: boolean,
 *   allowVaultPathFallback?: boolean,
 *   mode: "system" | "vault",
 *   pathSeparator: "/" | "\\",
 * }} CandidateResolutionOptions
 */

/**
 * @typedef {CandidateResolutionOptions & { maxCandidates?: number }} CandidateCollectionOptions
 */

/**
 * @typedef {{
 *   entityId: string | null,
 *   isDir: boolean,
 *   name: string,
 *   path: string,
 * }} ValidatedTransferCandidate
 */
