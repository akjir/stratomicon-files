// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified host-brokered Shell clipboard (`STRAT-PLUGIN-025`) controller for `stratomicon-files`:
 * cross-window Copy/Cut/Paste, `windowShell.registerClipboardTarget` staging, host-tracked
 * `shell.clipboard.getCutState()` / `onCutStateChange()` `.sf-item-cut` dimming, and legacy local fallback.
 */

import {
    PLUGIN_ID,
    resolveClipboardCapabilities,
    supportsFolderCopy,
} from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import { getLocationPath } from "../domain/file_browser_paths.js";
import {
    buildClipboardWriteSpec,
    canPasteFromClipboardInfo,
    CLIPBOARD_MIME_NOM_ENTITIES,
    CLIPBOARD_MIME_TEXT,
    resolveClipboardPayloadEntries,
    sanitizeSiblingCutPaths,
    TRANSFER_MIME_SYSTEM_FS,
    TRANSFER_MIME_VAULT_FILES,
} from "../domain/file_browser_transfer_codec.js";
import { pruneCompletedCutClipboardEntries } from "./file_browser_ops_helpers.js";

const ANONYMOUS_CUT_PASTE_LOCK_KEY = "__anonymous_cut__";
const PENDING_TARGET_WRITE_TTL_MS = 5000;
const REJECTED_PASTE_RESULT = Object.freeze({
    accepted: false,
    consumeCut: false,
    effect: /** @type {"none"} */ ("none"),
    message: null,
});

export const CLIPBOARD_TYPE_NOM_ENTITIES = CLIPBOARD_MIME_NOM_ENTITIES;
export const CLIPBOARD_TYPE_SYSTEM_FS = TRANSFER_MIME_SYSTEM_FS;
export const CLIPBOARD_TYPE_TEXT = CLIPBOARD_MIME_TEXT;
export const CLIPBOARD_TYPE_VAULT_FILES = TRANSFER_MIME_VAULT_FILES;

/**
 * Creates the per-window unified clipboard controller bridging `context.shell.clipboard`,
 * `windowShell.registerClipboardTarget`, host-tracked cut dimming, and legacy local fallback.
 * @param {ExplorerClipboardControllerDeps} deps Controller dependencies.
 * @returns {ExplorerClipboardController}
 */
export function createExplorerClipboardController(deps) {
    const {
        adapter, context, fileOps, getSelectedEntries, isInteractionBlocked,
        lifecycleSignal, notifyStatus, pluginId = PLUGIN_ID, scheduleRefresh, state, syncSelectionView,
    } = deps;
    const shell = context.shell;
    const clipboardCaps = resolveClipboardCapabilities(context);

    /** @type {ClipboardControllerRuntime} */
    const runtime = {
        activeCutPasteIds: new Set(),
        adapter,
        applyCutState(clipboardId, entries, paths) {
            state.clipboard = { clipboardId, entries: [...entries], mode: "cut", paths: [...paths] };
            syncSelectionView();
        },
        clipboardCaps,
        fileOps,
        getSelectedEntries,
        isInteractionBlocked,
        legacyCutPasteInFlight: false,
        lifecycleSignal,
        notifyStatus,
        pendingTargetWrite: null,
        pluginId,
        resetCutState(preservePending = false) {
            if (!preservePending) {
                runtime.pendingTargetWrite = null;
            }
            const hadCut = state.clipboard.mode === "cut" || state.clipboard.paths.length > 0;
            state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
            if (hadCut) {
                syncSelectionView();
            }
        },
        scheduleRefresh,
        shell,
        state,
        syncSelectionView,
    };

    const canPaste = () => {
        if (!clipboardCaps.hostManaged) {
            return canExecuteLegacyLocalPaste(state);
        }
        if (!clipboardCaps.canRead || typeof shell?.clipboard?.getInfo !== "function") {
            return false;
        }
        return canPasteFromClipboardInfo(state, shell.clipboard.getInfo());
    };

    const syncFromHostCutState = () => {
        if (lifecycleSignal.aborted || !clipboardCaps.hostManaged) {
            return;
        }
        if (typeof shell?.clipboard?.getCutState === "function") {
            handleHostCutStateChanged(runtime, shell.clipboard.getCutState());
        }
    };

    return {
        canPaste,
        clearCutState: () => runtime.resetCutState(false),
        copyEntries: (entries) => executeClipboardWrite(runtime, entries, "copy"),
        cutEntries: (entries) => executeClipboardWrite(runtime, entries, "cut"),
        getClipboardCapabilities: () => ({ ...clipboardCaps }),
        handleClipboardChanged: (rawInfo) => handleHostClipboardChanged(runtime, rawInfo),
        handleClipboardConsumed: (rawEvent) => handleHostClipboardConsumed(runtime, rawEvent),
        handleCutStateChanged: (rawCutState) => handleHostCutStateChanged(runtime, rawCutState),
        pasteEntries: (explicitTargetDir = null, explicitPayload = null) =>
            executePasteEntries(runtime, explicitTargetDir, explicitPayload),
        registerWindowClipboardTarget: (windowShell) => registerClipboardWindowTarget(runtime, windowShell),
        syncFromHostCutState,
    };
}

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

function commitClipboardEffectState(runtime, effect, clipboardId, entries, cutPaths) {
    if (effect === "cut") {
        runtime.applyCutState(clipboardId, entries, cutPaths);
        runtime.notifyStatus(formatClipboardStatus("Cut", entries.length, false), "info");
        return;
    }
    runtime.resetCutState(false);
    runtime.notifyStatus(formatClipboardStatus("Copied", entries.length, true), "info");
    runtime.syncSelectionView();
}

async function executeClipboardWrite(runtime, entries, effect) {
    const { clipboardCaps, lifecycleSignal, notifyStatus, shell, state, syncSelectionView } = runtime;
    const expectedEpoch = state.historyEpoch;
    const isCut = effect === "cut";
    const allowedByFs = isCut ? state.capabilities.canWrite : state.capabilities.canCopy;
    if (lifecycleSignal.aborted || !allowedByFs) {
        return false;
    }
    const built = buildClipboardWriteSpec(state, entries, effect);
    if (!built) {
        return false;
    }
    const cutPaths = isCut ? built.entries.map((entry) => entry.path) : [];
    runtime.pendingTargetWrite = null;
    if (!clipboardCaps.hostManaged) {
        if (isCut) {
            runtime.applyCutState(null, built.entries, cutPaths);
            notifyStatus(formatClipboardStatus("Cut", built.entries.length, false), "info");
            return true;
        }
        state.clipboard = { clipboardId: null, entries: [...built.entries], mode: "copy", paths: [] };
        notifyStatus(formatClipboardStatus("Copied", built.entries.length, true), "info");
        syncSelectionView();
        return true;
    }
    const actionLabel = isCut ? "Cutting to clipboard" : "Copying to clipboard";
    if (!clipboardCaps.canWrite) {
        notifyStatus(`${actionLabel} requires approving clipboard:write under Settings -> Plugins.`, "error");
        return false;
    }
    try {
        const written = await shell?.clipboard?.write(built.spec);
        if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
            return false;
        }
        if (!written) {
            notifyStatus("Clipboard write was rejected. Focus this window and try again.", "warn");
            return false;
        }
        if (!isClipboardWriteStillCurrent(shell, clipboardCaps.canRead, written)) {
            return false;
        }
        commitClipboardEffectState(runtime, effect, written.id ?? null, built.entries, cutPaths);
        return true;
    } catch (error) {
        if (!lifecycleSignal.aborted && state.historyEpoch === expectedEpoch) {
            notifyClipboardError(notifyStatus, error, "clipboard:write", actionLabel);
        }
        return false;
    }
}

async function executePasteEntries(runtime, explicitTargetDir, explicitPayload) {
    const { adapter, clipboardCaps, fileOps, lifecycleSignal, notifyStatus, resetCutState, shell, state } = runtime;
    const expectedEpoch = state.historyEpoch;
    if (lifecycleSignal.aborted) {
        return REJECTED_PASTE_RESULT;
    }
    const targetDir = resolvePasteTargetDirectory(state, explicitTargetDir);
    if (targetDir === null) {
        return REJECTED_PASTE_RESULT;
    }
    if (!clipboardCaps.hostManaged) {
        return runLegacyLocalPaste(runtime, targetDir);
    }
    if (explicitPayload === null && !clipboardCaps.canRead) {
        notifyStatus("Pasting from clipboard requires approving clipboard:read under Settings -> Plugins.", "error");
        return REJECTED_PASTE_RESULT;
    }
    /** @type {Readonly<ClipboardReadResult> | null} */
    let payload = explicitPayload;
    if (payload === null) {
        try {
            payload = (await shell?.clipboard?.read()) ?? null;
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
    const cutLockKey =
        payload.effect === "cut"
            ? typeof payload.id === "string" && payload.id.length > 0
                ? payload.id
                : ANONYMOUS_CUT_PASTE_LOCK_KEY
            : null;
    if (cutLockKey !== null) {
        if (runtime.activeCutPasteIds.has(cutLockKey)) {
            return REJECTED_PASTE_RESULT;
        }
        runtime.activeCutPasteIds.add(cutLockKey);
    }
    try {
        const resolvedEntries = await resolveClipboardPayloadEntries(adapter, state, payload, lifecycleSignal);
        if (resolvedEntries.length === 0 || lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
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
                await Promise.resolve(shell?.clipboard?.consumeCut?.(payload.id)).catch(() => {});
            } catch {
                // Ignore isolated test double consumeCut errors.
            }
            if (
                !lifecycleSignal.aborted &&
                state.historyEpoch === expectedEpoch &&
                (state.clipboard.clipboardId === null || state.clipboard.clipboardId === payload.id)
            ) {
                resetCutState(false);
            }
        }
        return Object.freeze({
            accepted,
            consumeCut: shouldConsumeCut,
            effect: accepted ? (transferMode === "move" ? "cut" : "copy") : "none",
            message: null,
        });
    } finally {
        if (cutLockKey !== null) {
            runtime.activeCutPasteIds.delete(cutLockKey);
        }
    }
}

function formatClipboardStatus(verb, count, appendSuffix) {
    const noun = count === 1 ? "item" : "items";
    return appendSuffix ? `${verb} ${count} ${noun} to clipboard.` : `${verb} ${count} ${noun}.`;
}

function handleHostClipboardChanged(runtime, rawInfo) {
    const { lifecycleSignal, pluginId, resetCutState, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    const info = /** @type {Readonly<ClipboardInfo> | null | undefined} */ (rawInfo);
    if (runtime.pendingTargetWrite !== null) {
        const pending = runtime.pendingTargetWrite;
        const isFresh =
            pending.historyEpoch === state.historyEpoch &&
            Date.now() - pending.createdAtMs <= PENDING_TARGET_WRITE_TTL_MS;
        if (!isFresh) {
            runtime.pendingTargetWrite = null;
        } else if (matchesPendingTargetWrite(info, pending, pluginId, state.windowId)) {
            runtime.pendingTargetWrite = null;
            commitClipboardEffectState(runtime, pending.effect, info?.id ?? null, pending.entries, pending.paths);
            return;
        }
    }
    if (state.clipboard.mode !== "cut") {
        return;
    }
    if (!info || !info.hasContent || info.effect !== "cut" || info.sourcePluginId !== pluginId) {
        resetCutState(true);
        return;
    }
    if (state.clipboard.clipboardId === null && info.sourceWindowId === state.windowId && info.id) {
        state.clipboard.clipboardId = info.id;
        return;
    }
    if (state.clipboard.clipboardId !== null && info.id && info.id !== state.clipboard.clipboardId) {
        resetCutState(true);
    }
}

function handleHostClipboardConsumed(runtime, rawEvent) {
    const { lifecycleSignal, pluginId, resetCutState, scheduleRefresh, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    const event =
        /** @type {{ id?: string | null, sourcePluginId?: string | null, sourceWindowId?: string | null } | null | undefined} */ (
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
}

/**
 * Reconciles host-broadcast `ClipboardCutState` (`shell.clipboard.getCutState()` /
 * `onCutStateChange()`) onto local `.sf-item-cut` visual dimming while preserving any locally
 * cut paths exceeding Stratomicon's 256-byte `cutKeys` transport cap in the originating window.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {unknown} rawCutState Host-delivered cut state snapshot.
 */
function handleHostCutStateChanged(runtime, rawCutState) {
    const { applyCutState, lifecycleSignal, resetCutState, state } = runtime;
    if (lifecycleSignal.aborted || !rawCutState || typeof rawCutState !== "object") {
        return;
    }
    const cutState = /** @type {Readonly<ClipboardCutState>} */ (rawCutState);
    const incomingId = typeof cutState.itemId === "string" && cutState.itemId.length > 0 ? cutState.itemId : null;
    if (!cutState.active) {
        if (state.clipboard.mode === "cut") {
            resetCutState(true);
        }
        return;
    }
    if (
        state.clipboard.mode === "cut" &&
        state.windowId !== null &&
        cutState.sourceWindowId === state.windowId &&
        (incomingId === null || state.clipboard.clipboardId === null || state.clipboard.clipboardId === incomingId) &&
        state.clipboard.paths.length > 0
    ) {
        if (state.clipboard.clipboardId === null && incomingId !== null) {
            state.clipboard.clipboardId = incomingId;
        }
        return;
    }
    const validPaths = sanitizeSiblingCutPaths(cutState.keys, state.capabilities.mode);
    if (validPaths.length === 0) {
        if (state.clipboard.mode === "cut" && state.clipboard.clipboardId !== incomingId) {
            resetCutState(true);
        }
        return;
    }
    applyCutState(incomingId, [], validPaths);
}

function isClipboardWriteStillCurrent(shell, canRead, written) {
    if (!canRead) {
        return true;
    }
    const currentInfo = shell?.clipboard?.getInfo?.() ?? null;
    return !currentInfo || !currentInfo.id || !written.id || currentInfo.id === written.id;
}

function matchesPendingTargetWrite(info, pending, pluginId, windowId) {
    if (!info || !info.hasContent || info.effect !== pending.effect || info.sourcePluginId !== pluginId) {
        return false;
    }
    if (pending.previousClipboardId !== null && info.id === pending.previousClipboardId) {
        return false;
    }
    return windowId === null || info.sourceWindowId === null || info.sourceWindowId === windowId;
}

function notifyClipboardError(notifyStatus, error, permission, actionLabel) {
    const code = error && typeof error === "object" ? /** @type {{ code?: unknown }} */ (error).code : null;
    if (code === "permission_denied") {
        notifyStatus(`${actionLabel} requires approving ${permission} under Settings -> Plugins.`, "error");
        return;
    }
    notifyStatus(formatPluginError(error), "error");
}

function registerClipboardWindowTarget(runtime, windowShell) {
    const { clipboardCaps, isInteractionBlocked, lifecycleSignal, state } = runtime;
    if (
        lifecycleSignal.aborted ||
        !clipboardCaps.hostManaged ||
        typeof windowShell?.registerClipboardTarget !== "function"
    ) {
        return () => {};
    }
    return windowShell.registerClipboardTarget({
        accepts: [CLIPBOARD_TYPE_SYSTEM_FS, CLIPBOARD_TYPE_VAULT_FILES],
        onCopy: () => stageOrCommitTargetWrite(runtime, "copy"),
        onCut: () => stageOrCommitTargetWrite(runtime, "cut"),
        onPaste: async (payload) => {
            if (isInteractionBlocked()) {
                return REJECTED_PASTE_RESULT;
            }
            return executePasteEntries(runtime, null, payload);
        },
        onProbe: (info) =>
            !isInteractionBlocked() &&
            state.navigation.location.kind === "directory" &&
            canPasteFromClipboardInfo(state, info),
        priority: 100,
    });
}

function resolvePasteTargetDirectory(state, explicitTargetDir) {
    if (explicitTargetDir !== null) {
        return explicitTargetDir;
    }
    return state.navigation.location.kind === "directory" ? getLocationPath(state.navigation.location) : null;
}

async function runLegacyLocalPaste(runtime, targetDir) {
    const { fileOps, lifecycleSignal, resetCutState, state, syncSelectionView } = runtime;
    if (state.clipboard.entries.length === 0) {
        return REJECTED_PASTE_RESULT;
    }
    const expectedEpoch = state.historyEpoch;
    const entries = [...state.clipboard.entries];
    const mode = state.clipboard.mode;
    const isCut = mode === "cut";
    if (isCut) {
        if (runtime.legacyCutPasteInFlight) {
            return REJECTED_PASTE_RESULT;
        }
        runtime.legacyCutPasteInFlight = true;
    }
    try {
        const result = await fileOps.executeTransfer(entries, targetDir, isCut ? "move" : "copy", {
            onBeforeRefresh(transferResult) {
                pruneCompletedCutClipboardEntries(state, mode, transferResult, {
                    expectedEpoch,
                    lifecycleSignal,
                    onCleared: () => resetCutState(false),
                    syncSelectionView,
                });
            },
        });
        if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
            return REJECTED_PASTE_RESULT;
        }
        const accepted = result.succeeded.length > 0;
        return Object.freeze({
            accepted,
            consumeCut: accepted && isCut && state.clipboard.entries.length === 0,
            effect: accepted ? (isCut ? "cut" : "copy") : "none",
            message: null,
        });
    } finally {
        if (isCut) {
            runtime.legacyCutPasteInFlight = false;
        }
    }
}

function stageOrCommitTargetWrite(runtime, effect) {
    const { clipboardCaps, getSelectedEntries, isInteractionBlocked, shell, state } = runtime;
    const allowedByFs = effect === "cut" ? state.capabilities.canWrite : state.capabilities.canCopy;
    if (isInteractionBlocked() || !allowedByFs || !clipboardCaps.canWrite) {
        return null;
    }
    const built = buildClipboardWriteSpec(state, getSelectedEntries(), effect);
    if (!built) {
        return null;
    }
    const cutPaths = effect === "cut" ? built.entries.map((entry) => entry.path) : [];
    if (!clipboardCaps.canRead) {
        runtime.pendingTargetWrite = null;
        commitClipboardEffectState(runtime, effect, null, built.entries, cutPaths);
        return built.spec;
    }
    const previousClipboardId = shell?.clipboard?.getInfo?.()?.id ?? state.clipboard.clipboardId ?? null;
    runtime.pendingTargetWrite = {
        createdAtMs: Date.now(),
        effect,
        entries: [...built.entries],
        historyEpoch: state.historyEpoch,
        paths: cutPaths,
        previousClipboardId,
    };
    return built.spec;
}

/**
 * @typedef {{
 *   createdAtMs: number,
 *   effect: ClipboardEffect,
 *   entries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   historyEpoch: number,
 *   paths: Array<string>,
 *   previousClipboardId: string | null,
 * }} PendingTargetWrite
 */

/**
 * @typedef {{
 *   activeCutPasteIds: Set<string>,
 *   adapter: Pick<import("../adapters/fs_adapter.js").ExplorerFsAdapter, "statPath">,
 *   applyCutState: (
 *       clipboardId: string | null,
 *       entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *       paths: ReadonlyArray<string>
 *   ) => void,
 *   clipboardCaps: { canRead: boolean, canWrite: boolean, hostManaged: boolean },
 *   fileOps: Pick<import("./file_browser_ops.js").FileOperationsApi, "executeTransfer">,
 *   getSelectedEntries: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   isInteractionBlocked: () => boolean,
 *   legacyCutPasteInFlight: boolean,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   pendingTargetWrite: PendingTargetWrite | null,
 *   pluginId: string,
 *   resetCutState: (preservePending?: boolean) => void,
 *   scheduleRefresh: () => void,
 *   shell: Partial<ShellPluginApi> | undefined,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} ClipboardControllerRuntime
 */

/**
 * @typedef {{
 *   adapter: Pick<import("../adapters/fs_adapter.js").ExplorerFsAdapter, "statPath">,
 *   context: Partial<ShellPluginContext>,
 *   fileOps: Pick<import("./file_browser_ops.js").FileOperationsApi, "executeTransfer">,
 *   getSelectedEntries: () => Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   isInteractionBlocked: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   pluginId?: string,
 *   scheduleRefresh: () => void,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} ExplorerClipboardControllerDeps
 */

/**
 * @typedef {{
 *   canPaste: () => boolean,
 *   clearCutState: () => void,
 *   copyEntries: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>) => Promise<boolean>,
 *   cutEntries: (entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>) => Promise<boolean>,
 *   getClipboardCapabilities: () => { canRead: boolean, canWrite: boolean, hostManaged: boolean },
 *   handleClipboardChanged: (info: unknown) => void,
 *   handleClipboardConsumed: (event: unknown) => void,
 *   handleCutStateChanged: (cutState: unknown) => void,
 *   pasteEntries: (
 *       explicitTargetDir?: string | null,
 *       explicitPayload?: Readonly<ClipboardReadResult> | null
 *   ) => Promise<Readonly<ClipboardPasteResult>>,
 *   registerWindowClipboardTarget: (windowShell: Readonly<WindowShellApi> | null | undefined) => () => void,
 *   syncFromHostCutState: () => void,
 * }} ExplorerClipboardController
 */
