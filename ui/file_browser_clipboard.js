// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified host-brokered Shell clipboard (`STRAT-PLUGIN-025`) controller and pure payload
 * builders for `stratomicon-files`: cross-window Copy/Cut/Paste, `app-docs` dual representations,
 * native OS file-list paste, sibling-window `.sf-item-cut` dimming, and legacy fallback.
 */

import {
    extractBasename,
    formatPluginError,
    getLocationPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    normalizePathCompareKey,
    PLUGIN_ID,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_model.js";
import { buildStubEntry } from "./file_browser_transfer.js";

export const CLIPBOARD_TYPE_NOM_ENTITIES = "stratomicon/nom-entities";
export const CLIPBOARD_TYPE_SYSTEM_FS = "stratomicon/system-fs-entries";
export const CLIPBOARD_TYPE_TEXT = "text/plain";
export const CLIPBOARD_TYPE_VAULT_FILES = "stratomicon/vault-files";

const MAX_CLIPBOARD_ENTRIES = 256;
const MAX_CLIPBOARD_TEXT_CHARS = 262_144;
const MAX_SAME_PLUGIN_META_BYTES = 24_000;
const MAX_STAT_CONCURRENCY = 8;
const REJECTED_PASTE_RESULT = Object.freeze({
    accepted: false,
    consumeCut: false,
    effect: /** @type {"none"} */ ("none"),
    message: null,
});
const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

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
    const cleanEntries = filterEntriesForEffect(entries, state.capabilities, effect);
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
        dataByType[CLIPBOARD_TYPE_TEXT] = plainText;
        types.push(CLIPBOARD_TYPE_TEXT);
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
        samePluginMeta: buildBoundedSamePluginMeta(cleanEntries, mode),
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
        const hasSystemEntries = info.types.includes(CLIPBOARD_TYPE_SYSTEM_FS);
        const hasBridgeableVaultEntries =
            info.types.includes(CLIPBOARD_TYPE_VAULT_FILES) &&
            typeof state.activeVaultPath === "string" &&
            state.activeVaultPath.length > 0;
        if (!hasSystemEntries && !hasBridgeableVaultEntries) {
            return false;
        }
        return isCut
            ? capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder)
            : capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
    }
    if (!info.types.includes(CLIPBOARD_TYPE_VAULT_FILES)) {
        return false;
    }
    if (isCut) {
        return capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder);
    }
    return capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
}

/**
 * Creates the per-window unified clipboard controller bridging `context.shell.clipboard`,
 * `windowShell.registerClipboardTarget`, sibling-window cut dimming, and legacy local fallback.
 * @param {ExplorerClipboardControllerDeps} deps Controller dependencies.
 * @returns {ExplorerClipboardController}
 */
export function createExplorerClipboardController(deps) {
    const {
        adapter,
        context,
        fileOps,
        getSelectedEntries,
        isInteractionBlocked,
        lifecycleSignal,
        notifyStatus,
        pluginId = PLUGIN_ID,
        scheduleRefresh,
        state,
        syncSelectionView,
    } = deps;
    const shell = context.shell;
    const clipboardCaps = resolveClipboardCapabilities(context);

    const emitSiblingCutEvent = (payload) => {
        if (lifecycleSignal.aborted || typeof shell?.emit !== "function") {
            return;
        }
        try {
            void Promise.resolve(shell.emit(`${pluginId}:clipboard-cut`, payload)).catch(() => {});
        } catch {
            // Ignore sibling broadcast failures in isolated test doubles.
        }
    };

    const resetCutState = (broadcast = false) => {
        const hadCut = state.clipboard.mode === "cut" || state.clipboard.paths.length > 0;
        const previousId = state.clipboard.clipboardId;
        state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
        if (hadCut && broadcast) {
            emitSiblingCutEvent({
                clear: true,
                clipboardId: previousId,
                mode: state.capabilities.mode,
                paths: [],
                sourceWindowId: state.windowId ?? null,
            });
        }
        if (hadCut) {
            syncSelectionView();
        }
    };

    const applyCutState = (clipboardId, entries, paths, broadcast) => {
        state.clipboard = {
            clipboardId,
            entries: [...entries],
            mode: "cut",
            paths: [...paths],
        };
        if (broadcast) {
            emitSiblingCutEvent({
                clear: false,
                clipboardId,
                mode: state.capabilities.mode,
                paths: [...paths],
                sourceWindowId: state.windowId ?? null,
            });
        }
        syncSelectionView();
    };

    const copyEntries = async (entries) => {
        const expectedEpoch = state.historyEpoch;
        if (lifecycleSignal.aborted || !state.capabilities.canCopy) {
            return false;
        }
        const built = buildClipboardWriteSpec(state, entries, "copy");
        if (!built) {
            return false;
        }
        if (!clipboardCaps.hostManaged) {
            const hadCut = state.clipboard.mode === "cut";
            state.clipboard = { clipboardId: null, entries: [...built.entries], mode: "copy", paths: [] };
            if (hadCut) {
                emitSiblingCutEvent({
                    clear: true,
                    clipboardId: null,
                    mode: state.capabilities.mode,
                    paths: [],
                    sourceWindowId: state.windowId ?? null,
                });
            }
            notifyStatus(formatClipboardStatus("Copied", built.entries.length, true), "info");
            syncSelectionView();
            return true;
        }
        if (!clipboardCaps.canWrite) {
            notifyStatus(
                "Copying to clipboard requires approving clipboard:write under Settings -> Plugins.",
                "error"
            );
            return false;
        }
        try {
            const written = await shell.clipboard?.write(built.spec);
            if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
                return false;
            }
            if (!written) {
                notifyStatus("Clipboard write was rejected. Focus this window and try again.", "warn");
                return false;
            }
            resetCutState(true);
            notifyStatus(formatClipboardStatus("Copied", built.entries.length, true), "info");
            syncSelectionView();
            return true;
        } catch (error) {
            if (!lifecycleSignal.aborted && state.historyEpoch === expectedEpoch) {
                notifyClipboardError(notifyStatus, error, "clipboard:write", "Copying to clipboard");
            }
            return false;
        }
    };

    const cutEntries = async (entries) => {
        const expectedEpoch = state.historyEpoch;
        if (lifecycleSignal.aborted || !state.capabilities.canWrite) {
            return false;
        }
        const built = buildClipboardWriteSpec(state, entries, "cut");
        if (!built) {
            return false;
        }
        const cutPaths = built.entries.map((entry) => entry.path);
        if (!clipboardCaps.hostManaged) {
            applyCutState(null, built.entries, cutPaths, true);
            notifyStatus(formatClipboardStatus("Cut", built.entries.length, false), "info");
            return true;
        }
        if (!clipboardCaps.canWrite) {
            notifyStatus(
                "Cutting to clipboard requires approving clipboard:write under Settings -> Plugins.",
                "error"
            );
            return false;
        }
        try {
            const written = await shell.clipboard?.write(built.spec);
            if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
                return false;
            }
            if (!written) {
                notifyStatus("Clipboard write was rejected. Focus this window and try again.", "warn");
                return false;
            }
            const currentInfo = shell.clipboard?.getInfo?.() ?? null;
            const stillCurrent =
                !currentInfo || !currentInfo.id || !written.id || currentInfo.id === written.id;
            if (stillCurrent) {
                applyCutState(written.id ?? null, built.entries, cutPaths, true);
            }
            notifyStatus(formatClipboardStatus("Cut", built.entries.length, false), "info");
            return true;
        } catch (error) {
            if (!lifecycleSignal.aborted && state.historyEpoch === expectedEpoch) {
                notifyClipboardError(notifyStatus, error, "clipboard:write", "Cutting to clipboard");
            }
            return false;
        }
    };

    const pasteEntries = async (explicitTargetDir = null, explicitPayload = null) => {
        const expectedEpoch = state.historyEpoch;
        if (lifecycleSignal.aborted) {
            return REJECTED_PASTE_RESULT;
        }
        const targetDir = resolvePasteTargetDirectory(state, explicitTargetDir);
        if (targetDir === null) {
            return REJECTED_PASTE_RESULT;
        }
        if (!clipboardCaps.hostManaged) {
            return runLegacyLocalPaste(state, fileOps, targetDir, () => resetCutState(true));
        }
        if (explicitPayload === null && !clipboardCaps.canRead) {
            notifyStatus(
                "Pasting from clipboard requires approving clipboard:read under Settings -> Plugins.",
                "error"
            );
            return REJECTED_PASTE_RESULT;
        }
        /** @type {Readonly<ClipboardReadResult> | null} */
        let payload = explicitPayload;
        if (payload === null) {
            try {
                payload = (await shell.clipboard?.read()) ?? null;
            } catch (error) {
                if (!lifecycleSignal.aborted && state.historyEpoch === expectedEpoch) {
                    notifyClipboardError(notifyStatus, error, "clipboard:read", "Pasting from clipboard");
                }
                return REJECTED_PASTE_RESULT;
            }
        }
        if (!payload || lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
            return REJECTED_PASTE_RESULT;
        }
        const resolvedEntries = await resolveClipboardPayloadEntries(adapter, state, payload, lifecycleSignal);
        if (
            resolvedEntries.length === 0 ||
            lifecycleSignal.aborted ||
            state.historyEpoch !== expectedEpoch
        ) {
            return REJECTED_PASTE_RESULT;
        }
        const transferMode = payload.effect === "cut" ? "move" : "copy";
        const result = await fileOps.executeTransfer(resolvedEntries, targetDir, transferMode);
        if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
            return REJECTED_PASTE_RESULT;
        }
        const accepted = result.succeeded.length > 0;
        const shouldConsumeCut =
            payload.effect === "cut" &&
            !result.cancelled &&
            result.succeeded.length > 0 &&
            result.failed.length === 0 &&
            result.skipped.length === 0;
        if (explicitPayload === null && shouldConsumeCut) {
            try {
                await Promise.resolve(shell.clipboard?.consumeCut?.(payload.id)).catch(() => {});
            } catch {
                // Ignore isolated test double consumeCut errors.
            }
            resetCutState(true);
        }
        return Object.freeze({
            accepted,
            consumeCut: shouldConsumeCut,
            effect: accepted ? (transferMode === "move" ? "cut" : "copy") : "none",
            message: null,
        });
    };

    const canPaste = () => {
        if (!clipboardCaps.hostManaged) {
            return canExecuteLegacyLocalPaste(state);
        }
        if (!clipboardCaps.canRead || typeof shell.clipboard?.getInfo !== "function") {
            return false;
        }
        return canPasteFromClipboardInfo(state, shell.clipboard.getInfo());
    };

    const broadcastCutStateIfOwned = () => {
        if (
            lifecycleSignal.aborted ||
            state.clipboard.mode !== "cut" ||
            state.clipboard.paths.length === 0
        ) {
            return;
        }
        if (clipboardCaps.hostManaged) {
            const info = shell.clipboard?.getInfo?.() ?? null;
            if (
                !info ||
                !info.hasContent ||
                info.effect !== "cut" ||
                info.sourcePluginId !== pluginId ||
                (state.clipboard.clipboardId !== null && info.id !== state.clipboard.clipboardId)
            ) {
                return;
            }
        }
        emitSiblingCutEvent({
            clear: false,
            clipboardId: state.clipboard.clipboardId,
            mode: state.capabilities.mode,
            paths: [...state.clipboard.paths],
            sourceWindowId: state.windowId ?? null,
        });
    };

    const handleClipboardChanged = (rawInfo) => {
        if (lifecycleSignal.aborted || state.clipboard.mode !== "cut") {
            return;
        }
        const info = /** @type {Readonly<ClipboardInfo> | null | undefined} */ (rawInfo);
        if (!info || !info.hasContent || info.effect !== "cut" || info.sourcePluginId !== pluginId) {
            resetCutState(false);
            return;
        }
        if (state.clipboard.clipboardId === null && info.sourceWindowId === state.windowId && info.id) {
            state.clipboard.clipboardId = info.id;
            emitSiblingCutEvent({
                clear: false,
                clipboardId: info.id,
                mode: state.capabilities.mode,
                paths: [...state.clipboard.paths],
                sourceWindowId: state.windowId ?? null,
            });
            return;
        }
        if (state.clipboard.clipboardId !== null && info.id && info.id !== state.clipboard.clipboardId) {
            resetCutState(false);
        }
    };

    const handleClipboardConsumed = (rawEvent) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        const event = /** @type {{ id?: string | null, sourcePluginId?: string | null, sourceWindowId?: string | null } | null | undefined} */ (
            rawEvent
        );
        if (event?.sourcePluginId && event.sourcePluginId !== pluginId) {
            return;
        }
        const hadMatchingCut =
            state.clipboard.mode === "cut" &&
            (!event?.id || !state.clipboard.clipboardId || state.clipboard.clipboardId === event.id);
        if (hadMatchingCut) {
            resetCutState(false);
            scheduleRefresh();
        } else if (event?.sourcePluginId === pluginId && event?.sourceWindowId === state.windowId) {
            scheduleRefresh();
        }
    };

    const handleSiblingCutSync = (rawPayload) => {
        if (lifecycleSignal.aborted || !rawPayload || typeof rawPayload !== "object") {
            return;
        }
        const payload = /** @type {Record<string, unknown>} */ (rawPayload);
        if (state.windowId !== null && payload.sourceWindowId === state.windowId) {
            return;
        }
        if (payload.mode !== state.capabilities.mode) {
            return;
        }
        const incomingId = typeof payload.clipboardId === "string" && payload.clipboardId.length > 0
            ? payload.clipboardId
            : null;
        if (payload.clear === true || !Array.isArray(payload.paths) || payload.paths.length === 0) {
            if (
                state.clipboard.mode === "cut" &&
                (incomingId === null || state.clipboard.clipboardId === null || state.clipboard.clipboardId === incomingId)
            ) {
                resetCutState(false);
            }
            return;
        }
        if (clipboardCaps.hostManaged) {
            const hostInfo = shell.clipboard?.getInfo?.() ?? null;
            if (
                hostInfo &&
                ((incomingId !== null && !hostInfo.hasContent) ||
                    (hostInfo.hasContent &&
                        (hostInfo.effect !== "cut" ||
                            hostInfo.sourcePluginId !== pluginId ||
                            (incomingId !== null && hostInfo.id !== null && hostInfo.id !== incomingId))))
            ) {
                return;
            }
        }
        const validPaths = sanitizeSiblingCutPaths(payload.paths, state.capabilities.mode);
        if (validPaths.length === 0) {
            return;
        }
        applyCutState(incomingId, [], validPaths, false);
    };

    const registerWindowClipboardTarget = (windowShell) => {
        if (
            lifecycleSignal.aborted ||
            !clipboardCaps.hostManaged ||
            typeof windowShell?.registerClipboardTarget !== "function"
        ) {
            return () => {};
        }
        return windowShell.registerClipboardTarget({
            accepts: [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_VAULT_FILES],
            onCopy: () => {
                if (isInteractionBlocked() || !state.capabilities.canCopy || !clipboardCaps.canWrite) {
                    return null;
                }
                const built = buildClipboardWriteSpec(state, getSelectedEntries(), "copy");
                if (!built) {
                    return null;
                }
                resetCutState(true);
                notifyStatus(formatClipboardStatus("Copied", built.entries.length, true), "info");
                return built.spec;
            },
            onCut: () => {
                if (isInteractionBlocked() || !state.capabilities.canWrite || !clipboardCaps.canWrite) {
                    return null;
                }
                const built = buildClipboardWriteSpec(state, getSelectedEntries(), "cut");
                if (!built) {
                    return null;
                }
                const cutPaths = built.entries.map((entry) => entry.path);
                applyCutState(null, built.entries, cutPaths, true);
                notifyStatus(formatClipboardStatus("Cut", built.entries.length, false), "info");
                return built.spec;
            },
            onPaste: async (payload) => {
                if (isInteractionBlocked()) {
                    return REJECTED_PASTE_RESULT;
                }
                return pasteEntries(null, payload);
            },
            onProbe: (info) =>
                !isInteractionBlocked() &&
                state.navigation.location.kind === "directory" &&
                canPasteFromClipboardInfo(state, info),
            priority: 100,
        });
    };

    return {
        broadcastCutStateIfOwned,
        canPaste,
        clearCutState: (options = {}) => resetCutState(Boolean(options?.broadcast)),
        copyEntries,
        cutEntries,
        getClipboardCapabilities: () => ({ ...clipboardCaps }),
        handleClipboardChanged,
        handleClipboardConsumed,
        handleSiblingCutSync,
        pasteEntries,
        registerWindowClipboardTarget,
    };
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
    const candidates = collectValidatedClipboardCandidates(payload, state);
    if (candidates.length === 0) {
        return [];
    }
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const resolved = [];
    for (let offset = 0; offset < candidates.length; offset += MAX_STAT_CONCURRENCY) {
        if (lifecycleSignal.aborted) {
            return [];
        }
        const chunk = candidates.slice(offset, offset + MAX_STAT_CONCURRENCY);
        const batch = await Promise.all(
            chunk.map(async (candidate) => {
                const statted = await adapter.statPath(candidate.path).catch(() => null);
                if (statted && statted.trashId === null) {
                    return statted;
                }
                const stub = buildStubEntry(candidate.path, candidate.name, candidate.isDir);
                stub.documentId = candidate.entityId;
                return stub;
            })
        );
        if (lifecycleSignal.aborted) {
            return [];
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
 * Builds a UTF-8 byte-bounded `samePluginMeta` object holding `{ mode, paths }`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Validated entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {{ mode: "system" | "vault", paths: Array<string> }}
 */
function buildBoundedSamePluginMeta(entries, mode) {
    /** @type {Array<string>} */
    const paths = [];
    let usedBytes = 32;
    for (const entry of entries) {
        const nextBytes = measureUtf8Bytes(entry.path) + 4;
        if (usedBytes + nextBytes > MAX_SAME_PLUGIN_META_BYTES) {
            break;
        }
        paths.push(entry.path);
        usedBytes += nextBytes;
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
        [CLIPBOARD_TYPE_SYSTEM_FS]: { entries: systemEntries },
    };
    const types = [CLIPBOARD_TYPE_SYSTEM_FS];
    const vaultPath = typeof state.activeVaultPath === "string" ? state.activeVaultPath : "";
    if (vaultPath.length === 0) {
        return { dataByType, types };
    }
    /** @type {Array<{ entityDirective: null, entityId: string | null, isDir: boolean, mimeType: string | null, name: string, relativePath: string }>} */
    const vaultEntries = [];
    for (const entry of entries) {
        if (entry.isSymlink) {
            return { dataByType, types };
        }
        const relativePath = resolveVaultRelativePathFromSystemPath(entry.path, vaultPath);
        if (relativePath === null) {
            return { dataByType, types };
        }
        vaultEntries.push({
            entityDirective: null,
            entityId: entry.documentId || null,
            isDir: Boolean(entry.isDir),
            mimeType: entry.mimeType || null,
            name: entry.name,
            relativePath,
        });
    }
    if (vaultEntries.length > 0) {
        dataByType[CLIPBOARD_TYPE_VAULT_FILES] = { entries: vaultEntries };
        types.push(CLIPBOARD_TYPE_VAULT_FILES);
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
        [CLIPBOARD_TYPE_VAULT_FILES]: { entries: vaultEntries },
    };
    const types = [CLIPBOARD_TYPE_VAULT_FILES];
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
        dataByType[CLIPBOARD_TYPE_NOM_ENTITIES] = { entities: nomEntities };
        types.push(CLIPBOARD_TYPE_NOM_ENTITIES);
    }
    return { dataByType, types };
}

/**
 * Evaluates whether legacy in-memory `state.clipboard` can be pasted on hosts lacking `shell.clipboard`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {boolean}
 */
function canExecuteLegacyLocalPaste(state) {
    const entries = state.clipboard.entries;
    if (!Array.isArray(entries) || entries.length === 0) {
        return false;
    }
    const hasFolders = entries.some((entry) => Boolean(entry?.isDir));
    if (state.clipboard.mode === "cut") {
        return state.capabilities.canWrite && (!hasFolders || state.capabilities.canMoveFolder);
    }
    return state.capabilities.canCopy && (!hasFolders || supportsFolderCopy(state.capabilities));
}

/**
 * Extracts deduplicated, security-validated candidate entry descriptors from an authorized clipboard payload.
 * @param {Readonly<ClipboardReadResult>} payload Clipboard payload.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {Array<{ entityId: string | null, isDir: boolean, name: string, path: string }>}
 */
function collectValidatedClipboardCandidates(payload, state) {
    const mode = state.capabilities.mode;
    const dataByType = payload.dataByType && typeof payload.dataByType === "object" ? payload.dataByType : {};
    const sysEntries = Array.isArray(dataByType[CLIPBOARD_TYPE_SYSTEM_FS]?.entries)
        ? dataByType[CLIPBOARD_TYPE_SYSTEM_FS].entries
        : null;
    const vaultEntries = Array.isArray(dataByType[CLIPBOARD_TYPE_VAULT_FILES]?.entries)
        ? dataByType[CLIPBOARD_TYPE_VAULT_FILES].entries
        : null;
    const useSystemSource = mode === "system" && sysEntries !== null && sysEntries.length > 0;
    const rawList = useSystemSource ? sysEntries : vaultEntries;
    if (!Array.isArray(rawList) || rawList.length === 0) {
        return [];
    }
    const seen = new Set();
    /** @type {Array<{ entityId: string | null, isDir: boolean, name: string, path: string }>} */
    const candidates = [];
    for (const rawItem of rawList) {
        if (candidates.length >= MAX_CLIPBOARD_ENTRIES) {
            break;
        }
        if (!rawItem || typeof rawItem !== "object") {
            continue;
        }
        const record = /** @type {Record<string, unknown>} */ (rawItem);
        const resolvedPath = resolveCandidatePathFromRecord(record, state, useSystemSource);
        if (!resolvedPath) {
            continue;
        }
        const key = normalizePathCompareKey(resolvedPath, mode);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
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
 * Filters entries eligible for Copy or Cut under active adapter capabilities and caps at `MAX_CLIPBOARD_ENTRIES`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {ClipboardEffect} effect Clipboard effect.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
function filterEntriesForEffect(entries, capabilities, effect) {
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
        if (valid.length >= MAX_CLIPBOARD_ENTRIES) {
            break;
        }
        if (!entry || entry.trashId !== null || (entry.isDir && !allowFolders)) {
            continue;
        }
        const isSafe = mode === "system" ? isSafeSystemPath(entry.path) : isSafeVaultRelativePath(entry.path);
        if (!isSafe) {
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
 * Formats a concise Sentence-case clipboard feedback toast.
 * @param {"Copied" | "Cut"} verb Action verb.
 * @param {number} count Affected item count.
 * @param {boolean} appendSuffix True when appending `"to clipboard."`.
 * @returns {string}
 */
function formatClipboardStatus(verb, count, appendSuffix) {
    const noun = count === 1 ? "item" : "items";
    return appendSuffix ? `${verb} ${count} ${noun} to clipboard.` : `${verb} ${count} ${noun}.`;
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
 * Measures UTF-8 serialized byte length of a JSON-safe value.
 * @param {unknown} value Candidate value.
 * @returns {number}
 */
function measureUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    return UTF8_ENCODER ? UTF8_ENCODER.encode(encoded).byteLength : encoded.length * 3;
}

/**
 * Reports a clipboard RPC error, translating `permission_denied` into Settings -> Plugins guidance.
 * @param {(message: string, tone?: string) => void} notifyStatus Status reporter.
 * @param {unknown} error Caught exception.
 * @param {"clipboard:read" | "clipboard:write"} permission Required host permission.
 * @param {string} actionLabel Sentence-case action prefix.
 */
function notifyClipboardError(notifyStatus, error, permission, actionLabel) {
    const code = error && typeof error === "object" ? /** @type {{ code?: unknown }} */ (error).code : null;
    if (code === "permission_denied") {
        notifyStatus(`${actionLabel} requires approving ${permission} under Settings -> Plugins.`, "error");
        return;
    }
    notifyStatus(formatPluginError(error), "error");
}

/**
 * Resolves one validated path in the active backend path space from a clipboard payload entry.
 * @param {Record<string, unknown>} record Raw clipboard entry record.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {boolean} useSystemSource True when reading from `stratomicon/system-fs-entries`.
 * @returns {string | null}
 */
function resolveCandidatePathFromRecord(record, state, useSystemSource) {
    if (state.capabilities.mode === "vault") {
        const candidate = typeof record.relativePath === "string" ? record.relativePath : "";
        return isSafeVaultRelativePath(candidate) ? candidate : null;
    }
    if (useSystemSource) {
        const candidate = typeof record.path === "string" ? record.path : "";
        return isSafeSystemPath(candidate) ? candidate : null;
    }
    const relativePath = typeof record.relativePath === "string" ? record.relativePath : "";
    if (!isSafeVaultRelativePath(relativePath) || typeof state.activeVaultPath !== "string") {
        return null;
    }
    return resolveSystemPathFromVaultRelativePath(
        relativePath,
        state.activeVaultPath,
        state.capabilities.pathSeparator
    );
}

/**
 * Resolves the active destination directory for Paste or returns `null` outside directory views.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {string | null} explicitTargetDir Optional target folder override.
 * @returns {string | null}
 */
function resolvePasteTargetDirectory(state, explicitTargetDir) {
    if (explicitTargetDir !== null) {
        return explicitTargetDir;
    }
    return state.navigation.location.kind === "directory"
        ? getLocationPath(state.navigation.location)
        : null;
}

/**
 * Executes legacy per-window clipboard paste on hosts without `STRAT-PLUGIN-025` `shell.clipboard`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Pick<import("./file_browser_ops.js").FileOperationsApi, "executeTransfer">} fileOps File operations.
 * @param {string} targetDir Destination directory path.
 * @param {() => void} onCutCleared Callback broadcasting cut clear when all cut items finish.
 * @returns {Promise<Readonly<ClipboardPasteResult>>}
 */
async function runLegacyLocalPaste(state, fileOps, targetDir, onCutCleared) {
    if (state.clipboard.entries.length === 0) {
        return REJECTED_PASTE_RESULT;
    }
    const entries = [...state.clipboard.entries];
    const mode = state.clipboard.mode;
    const result = await fileOps.executeTransfer(entries, targetDir, mode === "cut" ? "move" : "copy", {
        onBeforeRefresh(transferResult) {
            if (mode !== "cut" || state.clipboard.mode !== "cut" || transferResult.succeeded.length === 0) {
                return;
            }
            const movedSources = new Set(transferResult.succeeded.map((item) => item.sourcePath));
            state.clipboard.entries = state.clipboard.entries.filter((item) => !movedSources.has(item.path));
            state.clipboard.paths = state.clipboard.entries.map((item) => item.path);
            if (state.clipboard.entries.length === 0) {
                onCutCleared();
            }
        },
    });
    const accepted = result.succeeded.length > 0;
    return Object.freeze({
        accepted,
        consumeCut: mode === "cut" && state.clipboard.entries.length === 0,
        effect: accepted ? (mode === "cut" ? "cut" : "copy") : "none",
        message: null,
    });
}

/**
 * Validates and bounds sibling-window cut path lists for `.sf-item-cut` visual dimming.
 * @param {ReadonlyArray<unknown>} rawPaths Untrusted sibling path array.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<string>}
 */
function sanitizeSiblingCutPaths(rawPaths, mode) {
    /** @type {Array<string>} */
    const valid = [];
    const seen = new Set();
    for (const candidate of rawPaths) {
        if (valid.length >= MAX_CLIPBOARD_ENTRIES) {
            break;
        }
        if (typeof candidate !== "string") {
            continue;
        }
        const safe = mode === "system" ? isSafeSystemPath(candidate) : isSafeVaultRelativePath(candidate);
        if (!safe) {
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
 * Returns true when `capabilities` supports copying folders (falling back to non-vault default for legacy mocks).
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {boolean}
 */
function supportsFolderCopy(capabilities) {
    return typeof capabilities.canCopyFolder === "boolean"
        ? capabilities.canCopyFolder
        : capabilities.mode !== "vault";
}

/**
 * @typedef {{
 *   adapter: Pick<import("./fs_adapter.js").ExplorerFsAdapter, "statPath">,
 *   context: Partial<ShellPluginContext>,
 *   fileOps: Pick<import("./file_browser_ops.js").FileOperationsApi, "executeTransfer">,
 *   getSelectedEntries: () => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   isInteractionBlocked: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   pluginId?: string,
 *   scheduleRefresh: () => void,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} ExplorerClipboardControllerDeps
 */

/**
 * @typedef {{
 *   broadcastCutStateIfOwned: () => void,
 *   canPaste: () => boolean,
 *   clearCutState: (options?: { broadcast?: boolean }) => void,
 *   copyEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<boolean>,
 *   cutEntries: (entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>) => Promise<boolean>,
 *   getClipboardCapabilities: () => { canRead: boolean, canWrite: boolean, hostManaged: boolean },
 *   handleClipboardChanged: (info: unknown) => void,
 *   handleClipboardConsumed: (event: unknown) => void,
 *   handleSiblingCutSync: (payload: unknown) => void,
 *   pasteEntries: (
 *       explicitTargetDir?: string | null,
 *       explicitPayload?: Readonly<ClipboardReadResult> | null
 *   ) => Promise<Readonly<ClipboardPasteResult>>,
 *   registerWindowClipboardTarget: (windowShell: Readonly<WindowShellApi> | null | undefined) => () => void,
 * }} ExplorerClipboardController
 */
