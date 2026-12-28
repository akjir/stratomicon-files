// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified host-brokered Shell clipboard (`STRAT-PLUGIN-025`) controller for `stratomicon-files`:
 * cross-window Copy/Cut/Paste, `windowShell.registerClipboardTarget` staging, sibling-window
 * `.sf-item-cut` dimming, and legacy local fallback.
 */

import { formatPluginError, getLocationPath, PLUGIN_ID } from "./file_browser_model.js";
import {
    buildClipboardWriteSpec,
    canPasteFromClipboardInfo,
    CLIPBOARD_MIME_NOM_ENTITIES,
    CLIPBOARD_MIME_TEXT,
    resolveClipboardCapabilities,
    resolveClipboardPayloadEntries,
    sanitizeSiblingCutPaths,
    supportsFolderCopy,
    TRANSFER_MIME_SYSTEM_FS,
    TRANSFER_MIME_VAULT_FILES,
} from "./file_browser_transfer_codec.js";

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

export {
    buildClipboardWriteSpec,
    canPasteFromClipboardInfo,
    resolveClipboardCapabilities,
    resolveClipboardPayloadEntries,
};

/**
 * Creates the per-window unified clipboard controller bridging `context.shell.clipboard`,
 * `windowShell.registerClipboardTarget`, sibling-window cut dimming, and legacy local fallback.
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

    /** @type {ClipboardControllerRuntime} */
    const runtime = {
        adapter,
        applyCutState(clipboardId, entries, paths, broadcast) {
            state.clipboard = { clipboardId, entries: [...entries], mode: "cut", paths: [...paths] };
            if (broadcast) {
                emitSiblingCutEvent(buildSiblingCutEvent(state, false, clipboardId, [...paths]));
            }
            syncSelectionView();
        },
        clipboardCaps,
        emitSiblingCutEvent,
        fileOps,
        getSelectedEntries,
        isInteractionBlocked,
        lifecycleSignal,
        notifyStatus,
        pendingTargetWrite: null,
        pluginId,
        resetCutState(broadcast = false, preservePending = false) {
            if (!preservePending) {
                runtime.pendingTargetWrite = null;
            }
            const hadCut = state.clipboard.mode === "cut" || state.clipboard.paths.length > 0;
            const previousId = state.clipboard.clipboardId;
            state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
            if (hadCut && broadcast) {
                emitSiblingCutEvent(buildSiblingCutEvent(state, true, previousId, []));
            }
            if (hadCut) {
                syncSelectionView();
            }
        },
        scheduleRefresh,
        shell,
        state,
        syncSelectionView,
    };

    const broadcastCutStateIfOwned = () => {
        if (lifecycleSignal.aborted || state.clipboard.mode !== "cut" || state.clipboard.paths.length === 0) {
            return;
        }
        if (clipboardCaps.hostManaged) {
            const info = shell?.clipboard?.getInfo?.() ?? null;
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
        emitSiblingCutEvent(buildSiblingCutEvent(state, false, state.clipboard.clipboardId, [...state.clipboard.paths]));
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

    return {
        broadcastCutStateIfOwned,
        canPaste,
        clearCutState: (options = {}) => runtime.resetCutState(Boolean(options?.broadcast)),
        copyEntries: (entries) => executeClipboardWrite(runtime, entries, "copy"),
        cutEntries: (entries) => executeClipboardWrite(runtime, entries, "cut"),
        getClipboardCapabilities: () => ({ ...clipboardCaps }),
        handleClipboardChanged: (rawInfo) => handleHostClipboardChanged(runtime, rawInfo),
        handleClipboardConsumed: (rawEvent) => handleHostClipboardConsumed(runtime, rawEvent),
        handleSiblingCutSync: (rawPayload) => handleSiblingCutMessage(runtime, rawPayload),
        pasteEntries: (explicitTargetDir = null, explicitPayload = null) =>
            executePasteEntries(runtime, explicitTargetDir, explicitPayload),
        registerWindowClipboardTarget: (windowShell) => registerClipboardWindowTarget(runtime, windowShell),
    };
}

function buildSiblingCutEvent(state, clear, clipboardId, paths) {
    return {
        clear,
        clipboardId,
        mode: state.capabilities.mode,
        paths,
        sourceWindowId: state.windowId ?? null,
    };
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
 * Commits local cut dimming or copy clearing, sibling broadcasts, and status toast for an effect.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {ClipboardEffect} effect Clipboard effect (`"copy"` or `"cut"`).
 * @param {string | null} clipboardId Committed host clipboard ID when known.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Affected entries.
 * @param {ReadonlyArray<string>} cutPaths Entry paths for `"cut"` dimming.
 */
function commitClipboardEffectState(runtime, effect, clipboardId, entries, cutPaths) {
    if (effect === "cut") {
        runtime.applyCutState(clipboardId, entries, cutPaths, true);
        runtime.notifyStatus(formatClipboardStatus("Cut", entries.length, false), "info");
        return;
    }
    runtime.resetCutState(true);
    runtime.notifyStatus(formatClipboardStatus("Copied", entries.length, true), "info");
    runtime.syncSelectionView();
}

/**
 * Executes a direct Copy or Cut action via host `shell.clipboard.write` or legacy local state,
 * guarding against stale write resolutions when a newer clipboard item has already superseded it.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Candidate entries.
 * @param {ClipboardEffect} effect Clipboard effect (`"copy"` or `"cut"`).
 * @returns {Promise<boolean>}
 */
async function executeClipboardWrite(runtime, entries, effect) {
    const { clipboardCaps, emitSiblingCutEvent, lifecycleSignal, notifyStatus, shell, state, syncSelectionView } =
        runtime;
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
            runtime.applyCutState(null, built.entries, cutPaths, true);
            notifyStatus(formatClipboardStatus("Cut", built.entries.length, false), "info");
            return true;
        }
        const hadCut = state.clipboard.mode === "cut";
        state.clipboard = { clipboardId: null, entries: [...built.entries], mode: "copy", paths: [] };
        if (hadCut) {
            emitSiblingCutEvent(buildSiblingCutEvent(state, true, null, []));
        }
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
        if (!isClipboardWriteStillCurrent(shell, written)) {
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

/**
 * Executes a Paste action from host `shell.clipboard`, explicit `onPaste` payload, or legacy state.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {string | null} explicitTargetDir Optional target folder override.
 * @param {Readonly<ClipboardReadResult> | null} explicitPayload Optional authorized `onPaste` payload.
 * @returns {Promise<Readonly<ClipboardPasteResult>>}
 */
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
        resetCutState(true);
    }
    return Object.freeze({
        accepted,
        consumeCut: shouldConsumeCut,
        effect: accepted ? (transferMode === "move" ? "cut" : "copy") : "none",
        message: null,
    });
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
 * Reconciles host `clipboard:changed` notifications with staged `registerClipboardTarget` writes
 * and active local `.sf-item-cut` state.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {unknown} rawInfo Incoming `ClipboardInfo` payload.
 */
function handleHostClipboardChanged(runtime, rawInfo) {
    const { emitSiblingCutEvent, lifecycleSignal, pluginId, resetCutState, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    const info = /** @type {Readonly<ClipboardInfo> | null | undefined} */ (rawInfo);
    if (runtime.pendingTargetWrite !== null) {
        const pending = runtime.pendingTargetWrite;
        const isFresh = Date.now() - pending.createdAtMs <= PENDING_TARGET_WRITE_TTL_MS;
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
        resetCutState(false, true);
        return;
    }
    if (state.clipboard.clipboardId === null && info.sourceWindowId === state.windowId && info.id) {
        state.clipboard.clipboardId = info.id;
        emitSiblingCutEvent(buildSiblingCutEvent(state, false, info.id, [...state.clipboard.paths]));
        return;
    }
    if (state.clipboard.clipboardId !== null && info.id && info.id !== state.clipboard.clipboardId) {
        resetCutState(false, true);
    }
}

/**
 * Reconciles host `clipboard:consumed` notifications, clearing cut dimming and refreshing source windows.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {unknown} rawEvent Incoming consumption event payload.
 */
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
 * Synchronizes sibling-window `.sf-item-cut` visual dimming from `${pluginId}:clipboard-cut`.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {unknown} rawPayload Untrusted sibling event payload.
 */
function handleSiblingCutMessage(runtime, rawPayload) {
    const { applyCutState, clipboardCaps, lifecycleSignal, pluginId, resetCutState, shell, state } = runtime;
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
    const incomingId =
        typeof payload.clipboardId === "string" && payload.clipboardId.length > 0 ? payload.clipboardId : null;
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
        const hostInfo = shell?.clipboard?.getInfo?.() ?? null;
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
}

/**
 * Returns true when `written` has not been superseded by a newer clipboard record in `shell.clipboard`.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell API.
 * @param {Readonly<ClipboardInfo>} written Resolved write result.
 * @returns {boolean}
 */
function isClipboardWriteStillCurrent(shell, written) {
    const currentInfo = shell?.clipboard?.getInfo?.() ?? null;
    return !currentInfo || !currentInfo.id || !written.id || currentInfo.id === written.id;
}

/**
 * Returns true when a host `clipboard:changed` snapshot corresponds to a staged `onCopy`/`onCut` spec.
 * @param {Readonly<ClipboardInfo> | null | undefined} info Host clipboard snapshot.
 * @param {PendingTargetWrite} pending Staged target write metadata.
 * @param {string} pluginId Current plugin identifier.
 * @param {string | null} windowId Current window identifier.
 * @returns {boolean}
 */
function matchesPendingTargetWrite(info, pending, pluginId, windowId) {
    if (!info || !info.hasContent || info.effect !== pending.effect || info.sourcePluginId !== pluginId) {
        return false;
    }
    if (pending.previousClipboardId !== null && info.id === pending.previousClipboardId) {
        return false;
    }
    return windowId === null || info.sourceWindowId === null || info.sourceWindowId === windowId;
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
 * Registers the per-window `windowShell.registerClipboardTarget` handler, staging copy/cut metadata
 * until host `clipboard:changed` commits when `clipboardCaps.canRead` is true.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {Readonly<WindowShellApi> | null | undefined} windowShell Mounted window shell.
 * @returns {() => void}
 */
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
    return state.navigation.location.kind === "directory" ? getLocationPath(state.navigation.location) : null;
}

/**
 * Executes legacy per-window clipboard paste on hosts without `STRAT-PLUGIN-025` `shell.clipboard`,
 * broadcasting narrowed sibling cut paths on partial Cut completion.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {string} targetDir Destination directory path.
 * @returns {Promise<Readonly<ClipboardPasteResult>>}
 */
async function runLegacyLocalPaste(runtime, targetDir) {
    const { emitSiblingCutEvent, fileOps, lifecycleSignal, resetCutState, state, syncSelectionView } = runtime;
    if (state.clipboard.entries.length === 0) {
        return REJECTED_PASTE_RESULT;
    }
    const expectedEpoch = state.historyEpoch;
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
                resetCutState(true);
                return;
            }
            emitSiblingCutEvent(buildSiblingCutEvent(state, false, state.clipboard.clipboardId, [...state.clipboard.paths]));
            syncSelectionView();
        },
    });
    if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch) {
        return REJECTED_PASTE_RESULT;
    }
    const accepted = result.succeeded.length > 0;
    return Object.freeze({
        accepted,
        consumeCut: accepted && mode === "cut" && state.clipboard.entries.length === 0,
        effect: accepted ? (mode === "cut" ? "cut" : "copy") : "none",
        message: null,
    });
}

/**
 * Prepares a `ClipboardWriteSpec` for a `windowShell.registerClipboardTarget` `onCopy`/`onCut` call,
 * staging pending state until host `clipboard:changed` when `clipboardCaps.canRead` is true.
 * @param {ClipboardControllerRuntime} runtime Shared controller runtime.
 * @param {ClipboardEffect} effect Clipboard effect (`"copy"` or `"cut"`).
 * @returns {ClipboardWriteSpec | null}
 */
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
        paths: cutPaths,
        previousClipboardId,
    };
    return built.spec;
}

/**
 * @typedef {{
 *   createdAtMs: number,
 *   effect: ClipboardEffect,
 *   entries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   paths: Array<string>,
 *   previousClipboardId: string | null,
 * }} PendingTargetWrite
 */

/**
 * @typedef {{
 *   adapter: Pick<import("./fs_adapter.js").ExplorerFsAdapter, "statPath">,
 *   applyCutState: (
 *       clipboardId: string | null,
 *       entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *       paths: ReadonlyArray<string>,
 *       broadcast: boolean
 *   ) => void,
 *   clipboardCaps: { canRead: boolean, canWrite: boolean, hostManaged: boolean },
 *   emitSiblingCutEvent: (payload: Record<string, unknown>) => void,
 *   fileOps: Pick<import("./file_browser_ops.js").FileOperationsApi, "executeTransfer">,
 *   getSelectedEntries: () => Array<import("./fs_adapter.js").ExplorerEntry>,
 *   isInteractionBlocked: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   pendingTargetWrite: PendingTargetWrite | null,
 *   pluginId: string,
 *   resetCutState: (broadcast?: boolean, preservePending?: boolean) => void,
 *   scheduleRefresh: () => void,
 *   shell: Partial<ShellPluginApi> | undefined,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   syncSelectionView: () => void,
 * }} ClipboardControllerRuntime
 */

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
