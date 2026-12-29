// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Host-brokered cross-window typed data transfer (`STRAT-PLUGIN-024`) controller for `stratomicon-files`.
 * Handles outgoing `windowShell.startDrag` sessions, payload/metadata byte bounding, and incoming
 * `windowShell.registerDropTarget` highlight lifecycle and validated drop commits.
 */

import { supportsFolderCopy } from "../domain/file_browser_constants.js";
import { getLocationPath } from "../domain/file_browser_paths.js";
import {
    collectValidatedTransferCandidates,
    hydrateTransferCandidates,
    isSafeTransferEntryPath,
    MAX_TRANSFER_CANDIDATES,
    measureUtf8Bytes,
    projectSystemEntriesToVault,
    TRANSFER_MIME_SYSTEM_FS,
    TRANSFER_MIME_VAULT_FILES,
} from "../domain/file_browser_transfer_codec.js";
import {
    canPinDirectoryPaths,
    nudgeScrollContainerEdge,
    resolveIncomingTransferTarget,
} from "../domain/file_browser_transfer_hit_test.js";

const CLICK_SUPPRESS_MS = 250;
const DROP_TARGET_CLASS = "sf-drop-target";
const DROP_TARGET_PANE_CLASS = "sf-drop-target-pane";
const ITEM_DRAGGING_CLASS = "sf-item-dragging";
const MAX_DROP_CANDIDATES = MAX_TRANSFER_CANDIDATES;
const MAX_PAYLOAD_BYTES = 240_000;
const MAX_SAME_PLUGIN_META_BYTES = 28_000;
const MAX_SAME_PLUGIN_META_ENTRIES = 160;

export const TRANSFER_TYPE_SYSTEM_FS = TRANSFER_MIME_SYSTEM_FS;
export const TRANSFER_TYPE_VAULT_FILES = TRANSFER_MIME_VAULT_FILES;

/**
 * Builds a validated `WindowTransferDragSpec` for `entries`, or returns `null` when dragging is disallowed.
 * Offers both `stratomicon/system-fs-entries` and `stratomicon/vault-files` when all Desktop System-FS
 * entries are non-symlink paths inside the active Stratomicon Vault so `app-docs` accepts them directly.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Dragged non-trashed entries.
 * @returns {WindowTransferDragSpec | null}
 */
export function buildEntryDragSpec(state, entries) {
    const mode = state.capabilities.mode;
    const cleanEntries = entries.filter(
        (entry) => Boolean(entry) && entry.trashId === null && isSafeTransferEntryPath(entry.path, mode)
    );
    if (cleanEntries.length === 0) {
        return null;
    }
    const { payloadEntries } = buildTransferPayloadEntries(state, cleanEntries);
    const boundedPayload = buildBoundedPayload(payloadEntries, mode, state.activeVaultPath);
    const effectiveCount = boundedPayload.entries.length;
    if (effectiveCount === 0) {
        return null;
    }
    const effectiveEntries =
        effectiveCount === cleanEntries.length ? cleanEntries : cleanEntries.slice(0, effectiveCount);
    const allDirs = effectiveEntries.every((entry) => entry.isDir);
    const hasFolders = effectiveEntries.some((entry) => entry.isDir);
    const canPin = allDirs && canPinDirectoryPaths(state, effectiveEntries.map((entry) => entry.path));
    const allowedEffects = resolveOutgoingAllowedEffects(state.capabilities, hasFolders, canPin);
    if (allowedEffects.length === 0) {
        return null;
    }
    const types = resolvePayloadTransferTypes(mode, boundedPayload.entries);
    const kinds = collectUniqueEntryKinds(effectiveEntries);
    const sourceDir =
        state.navigation.location.kind === "directory" ? getLocationPath(state.navigation.location) : null;
    const boundedMeta = buildBoundedSamePluginMeta(effectiveEntries, mode, sourceDir);

    return {
        allowedEffects,
        hints: { allDirs, canPin, hasFolders, kinds, mode },
        itemCount: effectiveCount,
        payload: boundedPayload,
        preview: {
            count: effectiveCount,
            icon: allDirs ? "folder" : "file-text",
            label: effectiveCount === 1 ? effectiveEntries[0].name : `${effectiveCount} items`,
        },
        samePluginMeta: boundedMeta,
        types,
    };
}

/**
 * Creates a per-window cross-window transfer controller managing outgoing `windowShell.startDrag`,
 * click suppression, dragging CSS state, incoming `windowShell.registerDropTarget`, and highlight cleanup.
 * @param {TransferDragControllerDeps} deps Controller dependencies.
 * @returns {ExplorerTransferDragController}
 */
export function createExplorerTransferDragController(deps) {
    const { adapter, controller, lifecycleSignal, state } = deps;
    let activeDragToken = 0;
    let suppressClickUntil = 0;
    /** @type {Element | null} */
    let highlightedElement = null;
    let highlightedIsPane = false;
    /** @type {Array<HTMLElement>} */
    let draggingElements = [];
    let dropTargetDisposer = /** @type {(() => void) | null} */ (null);
    let disposed = false;

    const clearDropHighlight = () => {
        if (highlightedElement) {
            highlightedElement.classList.remove(DROP_TARGET_CLASS, DROP_TARGET_PANE_CLASS);
            highlightedElement = null;
            highlightedIsPane = false;
        }
    };

    const setDropHighlight = (element, isPaneBody) => {
        if (highlightedElement === element && highlightedIsPane === isPaneBody) {
            return;
        }
        clearDropHighlight();
        if (element) {
            element.classList.add(isPaneBody ? DROP_TARGET_PANE_CLASS : DROP_TARGET_CLASS);
            highlightedElement = element;
            highlightedIsPane = isPaneBody;
        }
    };

    const clearDraggingState = () => {
        for (const node of draggingElements) {
            node.classList.remove(ITEM_DRAGGING_CLASS);
        }
        draggingElements = [];
    };

    const markDraggingElements = (entries, fallbackElement) => {
        clearDraggingState();
        const host = state.pane.refs?.contentHost ?? null;
        if (host) {
            const draggedPaths = new Set(entries.map((entry) => entry.path));
            for (const node of host.querySelectorAll("[data-sf-entry-path]")) {
                const nodePath = node.getAttribute("data-sf-entry-path");
                if (nodePath && draggedPaths.has(nodePath)) {
                    node.classList.add(ITEM_DRAGGING_CLASS);
                    draggingElements.push(/** @type {HTMLElement} */ (node));
                }
            }
        }
        if (draggingElements.length === 0 && fallbackElement) {
            fallbackElement.classList.add(ITEM_DRAGGING_CLASS);
            draggingElements.push(fallbackElement);
        }
    };

    const evaluateOffer = (offer) => {
        if (disposed || lifecycleSignal.aborted || controller.isInteractionBlocked()) {
            return null;
        }
        return resolveIncomingTransferTarget(state, offer);
    };

    const registerDropTarget = (windowShell) => {
        dropTargetDisposer?.();
        dropTargetDisposer = null;
        if (disposed || typeof windowShell?.registerDropTarget !== "function") {
            return () => {};
        }
        const dispose = windowShell.registerDropTarget({
            accepts: [TRANSFER_TYPE_SYSTEM_FS, TRANSFER_TYPE_VAULT_FILES],
            onDragLeave: () => {
                clearDropHighlight();
            },
            onDragOver: (offer) => {
                const match = evaluateOffer(offer);
                if (!match) {
                    clearDropHighlight();
                    return false;
                }
                if (match.scrollContainer) {
                    nudgeScrollContainerEdge(match.scrollContainer, offer.localY, state.ui.dom.readBoundingRect);
                }
                setDropHighlight(match.element, Boolean(match.isPaneBody));
                return { accepted: true, effect: match.effect, label: match.label };
            },
            onDrop: async (transfer) => {
                clearDropHighlight();
                const match = evaluateOffer(transfer);
                if (!match) {
                    return { accepted: false };
                }
                return commitIncomingTransfer({
                    adapter,
                    controller,
                    lifecycleSignal,
                    match,
                    state,
                    transfer,
                });
            },
        });
        dropTargetDisposer = typeof dispose === "function" ? dispose : null;
        return () => {
            clearDropHighlight();
            dropTargetDisposer?.();
            dropTargetDisposer = null;
        };
    };

    const startEntryDrag = (pointerEvent, entries, sourceElement) => {
        const windowShell = state.windowShell;
        if (disposed || lifecycleSignal.aborted || typeof windowShell?.startDrag !== "function") {
            return false;
        }
        const spec = buildEntryDragSpec(state, entries);
        if (!spec) {
            return false;
        }
        const token = ++activeDragToken;
        markDraggingElements(entries, sourceElement);
        let dragPromise;
        try {
            dragPromise = Promise.resolve(windowShell.startDrag(pointerEvent, spec));
        } catch {
            if (token === activeDragToken) {
                clearDraggingState();
            }
            return false;
        }
        void dragPromise
            .then((result) => {
                if (token === activeDragToken) {
                    clearDraggingState();
                }
                if (disposed || lifecycleSignal.aborted || token !== activeDragToken || !result || result.cancelled) {
                    return;
                }
                suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
                if (result.accepted && result.effect === "move" && result.targetWindowId !== state.windowId) {
                    void controller.refreshAllPanes();
                }
            })
            .catch(() => {
                if (token === activeDragToken) {
                    clearDraggingState();
                }
            });
        return true;
    };

    return {
        clearDropHighlight,
        dispose() {
            disposed = true;
            activeDragToken += 1;
            clearDropHighlight();
            clearDraggingState();
            dropTargetDisposer?.();
            dropTargetDisposer = null;
        },
        registerDropTarget,
        shouldSuppressClick: () => Date.now() < suppressClickUntil,
        startEntryDrag,
    };
}

/**
 * Bounds outgoing `payload` entries under `MAX_PAYLOAD_BYTES` UTF-8 bytes in `O(N)` time.
 * @param {Array<Record<string, unknown>>} payloadEntries Full normalized entry list.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {string | null} vaultPath Active vault path when known.
 * @returns {{ entries: Array<Record<string, unknown>>, mode: "system" | "vault", vaultPath: string | null }}
 */
function buildBoundedPayload(payloadEntries, mode, vaultPath) {
    let usedBytes = measureUtf8Bytes({ entries: [], mode, vaultPath });
    /** @type {Array<Record<string, unknown>>} */
    const trimmed = [];
    for (const item of payloadEntries) {
        const itemBytes = measureUtf8Bytes(item);
        const nextBytes = usedBytes + (trimmed.length > 0 ? 1 : 0) + itemBytes;
        if (nextBytes > MAX_PAYLOAD_BYTES) {
            break;
        }
        trimmed.push(item);
        usedBytes = nextBytes;
    }
    return { entries: trimmed, mode, vaultPath };
}

/**
 * Serializes bounded same-plugin hover metadata (`<= 28_000` UTF-8 bytes and `<= 160` entries)
 * for accurate self/parent hit-testing beneath the host `32 KiB` limit.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Dragged entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {string | null} sourceDir Source directory path when known.
 * @returns {{ entries: Array<{ isDir: boolean, path: string }>, mode: "system" | "vault", sourceDir: string | null, truncated: boolean }}
 */
function buildBoundedSamePluginMeta(entries, mode, sourceDir) {
    let usedBytes = measureUtf8Bytes({ entries: [], mode, sourceDir, truncated: false });
    /** @type {Array<{ isDir: boolean, path: string }>} */
    const metaEntries = [];
    let truncated = false;
    for (const entry of entries) {
        if (metaEntries.length >= MAX_SAME_PLUGIN_META_ENTRIES) {
            truncated = true;
            break;
        }
        const item = { isDir: entry.isDir, path: entry.path };
        const itemBytes = measureUtf8Bytes(item);
        const nextBytes = usedBytes + (metaEntries.length > 0 ? 1 : 0) + itemBytes;
        if (nextBytes > MAX_SAME_PLUGIN_META_BYTES) {
            truncated = true;
            break;
        }
        metaEntries.push(item);
        usedBytes = nextBytes;
    }
    return { entries: metaEntries, mode, sourceDir, truncated };
}

/**
 * Builds normalized transfer payload entries for `cleanEntries`, attaching `relativePath`
 * for Vault entries and non-symlink Desktop entries inside `state.activeVaultPath`.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} cleanEntries Non-trashed validated entries.
 * @returns {{ payloadEntries: Array<Record<string, unknown>> }}
 */
function buildTransferPayloadEntries(state, cleanEntries) {
    if (state.capabilities.mode === "vault") {
        return {
            payloadEntries: cleanEntries.map((entry) => ({
                displayName: entry.name,
                entityId: entry.documentId,
                isDir: entry.isDir,
                kind: entry.isDir ? "folder" : "file",
                name: entry.name,
                path: entry.path,
                relativePath: entry.path,
            })),
        };
    }
    const { relativePaths } = projectSystemEntriesToVault(cleanEntries, state.activeVaultPath);
    const payloadEntries = cleanEntries.map((entry, index) => {
        const relativePath = relativePaths[index];
        return {
            displayName: entry.name,
            entityId: entry.documentId,
            isDir: entry.isDir,
            kind: entry.isDir ? "folder" : "file",
            name: entry.name,
            path: entry.path,
            ...(relativePath !== null ? { relativePath } : {}),
        };
    });
    return { payloadEntries };
}

/**
 * Collects unique `"file"` / `"folder"` kind tags matching `app-docs` `hints.kinds` conventions.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Dragged entries.
 * @returns {Array<"file" | "folder">}
 */
function collectUniqueEntryKinds(entries) {
    /** @type {Set<"file" | "folder">} */
    const kinds = new Set();
    for (const entry of entries) {
        kinds.add(entry.isDir ? "folder" : "file");
    }
    return [...kinds];
}

/**
 * Executes a validated incoming transfer drop against Pin, Trash, or directory move/copy while
 * guarding against mid-hydration abort or `state.historyEpoch` transitions.
 * @param {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   lifecycleSignal: AbortSignal,
 *   match: import("../domain/file_browser_transfer_hit_test.js").ResolvedIncomingTarget,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   transfer: Readonly<WindowTransferDropPayload>,
 * }} args Drop commit dependencies.
 * @returns {Promise<WindowDropCommitResult>}
 */
async function commitIncomingTransfer(args) {
    const { adapter, controller, lifecycleSignal, match, state, transfer } = args;
    const expectedEpoch = state.historyEpoch;
    const entries = await resolveDropPayloadEntries(adapter, state, transfer, lifecycleSignal);
    if (lifecycleSignal.aborted || state.historyEpoch !== expectedEpoch || entries.length === 0) {
        return { accepted: false };
    }
    if (match.kind === "pin") {
        const dirPaths = entries.filter((entry) => entry.isDir).map((entry) => entry.path);
        if (dirPaths.length === 0) {
            return { accepted: false };
        }
        await controller.actions.pinFolders(dirPaths);
        return { accepted: true, effect: transfer.effect };
    }
    if (match.kind === "trash") {
        const trashed = await controller.actions.trashDroppedEntries(entries);
        return { accepted: Boolean(trashed), effect: "move" };
    }
    if (match.kind === "directory" && typeof match.path === "string") {
        const transferMode = transfer.effect === "copy" ? "copy" : "move";
        const result = await controller.actions.executeDroppedTransfer(entries, match.path, transferMode);
        const accepted = Boolean(result && result.succeeded.length > 0);
        return { accepted, effect: transferMode };
    }
    return { accepted: false };
}

/**
 * Resolves valid `ExplorerEntry` records from a committed transfer payload, capping at `256`
 * candidates, rejecting tilde shorthands, and statting in bounded chunks.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {Readonly<WindowTransferDropPayload>} transfer Committed transfer payload.
 * @param {AbortSignal} lifecycleSignal Window abort signal.
 * @returns {Promise<Array<import("../adapters/fs_adapter.js").ExplorerEntry>>}
 */
async function resolveDropPayloadEntries(adapter, state, transfer, lifecycleSignal) {
    const payloadRecord =
        transfer.payload && typeof transfer.payload === "object"
            ? /** @type {Record<string, unknown>} */ (transfer.payload)
            : null;
    const rawEntries = Array.isArray(payloadRecord?.entries) ? payloadRecord.entries : [];
    if (rawEntries.length === 0) {
        return [];
    }
    const types = Array.isArray(transfer.types) ? transfer.types : [];
    const candidates = collectValidatedTransferCandidates(rawEntries, {
        activeVaultPath: state.activeVaultPath,
        allowSystemPath: types.includes(TRANSFER_TYPE_SYSTEM_FS),
        allowVaultPath: types.includes(TRANSFER_TYPE_VAULT_FILES),
        allowVaultPathFallback: true,
        maxCandidates: MAX_DROP_CANDIDATES,
        mode: state.capabilities.mode,
        pathSeparator: state.capabilities.pathSeparator,
    });
    const hydrated = await hydrateTransferCandidates(adapter, candidates, lifecycleSignal);
    return hydrated ?? [];
}

/**
 * Computes permitted outgoing transfer effects for the active capabilities and dragged selection.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {boolean} hasFolders True when selection contains at least one directory.
 * @param {boolean} canPin True when selection can be pinned in the sidebar.
 * @returns {Array<"copy" | "move">}
 */
function resolveOutgoingAllowedEffects(capabilities, hasFolders, canPin) {
    /** @type {Array<"copy" | "move">} */
    const effects = [];
    const canMove =
        capabilities.mode === "vault"
            ? (capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder)) || canPin
            : capabilities.canWrite || capabilities.canTrash || canPin;
    const canCopy = capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
    if (canMove) {
        effects.push("move");
    }
    if (canCopy) {
        effects.push("copy");
    }
    return effects;
}

/**
 * Computes advertised MIME transfer types from the bounded outgoing entry list.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {ReadonlyArray<Record<string, unknown>>} boundedEntries Bounded payload entries.
 * @returns {Array<string>}
 */
function resolvePayloadTransferTypes(mode, boundedEntries) {
    if (mode === "vault") {
        return [TRANSFER_TYPE_VAULT_FILES];
    }
    const allHaveRelativePath =
        boundedEntries.length > 0 &&
        boundedEntries.every((item) => typeof item.relativePath === "string" && item.relativePath.length > 0);
    return allHaveRelativePath
        ? [TRANSFER_TYPE_SYSTEM_FS, TRANSFER_TYPE_VAULT_FILES]
        : [TRANSFER_TYPE_SYSTEM_FS];
}

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   lifecycleSignal: AbortSignal,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} TransferDragControllerDeps
 */

/**
 * @typedef {{
 *   clearDropHighlight: () => void,
 *   dispose: () => void,
 *   registerDropTarget: (windowShell: Readonly<WindowShellApi> | null | undefined) => () => void,
 *   shouldSuppressClick: () => boolean,
 *   startEntryDrag: (
 *       pointerEvent: PointerEvent,
 *       entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *       sourceElement: HTMLElement | null
 *   ) => boolean,
 * }} ExplorerTransferDragController
 */
