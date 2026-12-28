// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Host-brokered cross-window typed data transfer (`STRAT-PLUGIN-024`) for `stratomicon-files`.
 * Handles outgoing `windowShell.startDrag` sessions and incoming `windowShell.registerDropTarget`
 * hit-testing, drop highlights, and commits across sibling `stratomicon-files` windows and
 * Stratomicon's Vault Workspace (`app-docs`).
 */

import {
    extractBasename,
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    normalizePathCompareKey,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_model.js";
import { getPaneScrollContainer } from "./file_browser_pane_view.js";
import { buildStubEntry } from "./file_browser_transfer.js";
import { isPointInPositiveRect } from "./file_browser_ui_helpers.js";

const CLICK_SUPPRESS_MS = 250;
const DROP_TARGET_CLASS = "sf-drop-target";
const DROP_TARGET_PANE_CLASS = "sf-drop-target-pane";
const EDGE_SCROLL_MARGIN_PX = 32;
const EDGE_SCROLL_STEP_PX = 16;
const ITEM_DRAGGING_CLASS = "sf-item-dragging";
const MAX_PAYLOAD_BYTES = 240_000;
const MAX_PINNED_PATHS = 64;
const MAX_SAME_PLUGIN_META_ENTRIES = 160;
const MAX_STAT_CONCURRENCY = 8;
const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

export const TRANSFER_TYPE_SYSTEM_FS = "stratomicon/system-fs-entries";
export const TRANSFER_TYPE_VAULT_FILES = "stratomicon/vault-files";

/**
 * Builds a validated `WindowTransferDragSpec` for `entries`, or returns `null` when dragging is disallowed.
 * Offers both `stratomicon/system-fs-entries` and `stratomicon/vault-files` when all Desktop System-FS
 * entries are non-symlink paths inside the active Stratomicon Vault so `app-docs` accepts them directly.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Dragged non-trashed entries.
 * @returns {WindowTransferDragSpec | null}
 */
export function buildEntryDragSpec(state, entries) {
    const cleanEntries = entries.filter((entry) => Boolean(entry) && entry.trashId === null);
    if (cleanEntries.length === 0) {
        return null;
    }
    const mode = state.capabilities.mode;
    const allDirs = cleanEntries.every((entry) => entry.isDir);
    const hasFolders = cleanEntries.some((entry) => entry.isDir);
    const canPin = allDirs && canPinDirectoryPaths(state, cleanEntries.map((entry) => entry.path));
    const allowedEffects = resolveOutgoingAllowedEffects(state.capabilities, hasFolders, canPin);
    if (allowedEffects.length === 0) {
        return null;
    }
    const { payloadEntries, types } = buildTransferTypesAndEntries(state, cleanEntries);
    const kinds = collectUniqueEntryKinds(cleanEntries);
    const sourceDir =
        state.navigation.location.kind === "directory" ? getLocationPath(state.navigation.location) : null;
    const boundedMeta = buildBoundedSamePluginMeta(cleanEntries, mode, sourceDir);
    const boundedPayload = buildBoundedPayload(payloadEntries, mode, state.activeVaultPath);

    return {
        allowedEffects,
        hints: { allDirs, canPin, hasFolders, kinds, mode },
        itemCount: cleanEntries.length,
        payload: boundedPayload,
        preview: {
            count: cleanEntries.length,
            icon: allDirs ? "folder" : "file-text",
            label: cleanEntries.length === 1 ? cleanEntries[0].name : `${cleanEntries.length} items`,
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
        markDraggingElements(entries, sourceElement);
        void Promise.resolve(windowShell.startDrag(pointerEvent, spec))
            .then((result) => {
                clearDraggingState();
                if (!result || result.cancelled) {
                    return;
                }
                suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
                if (
                    !lifecycleSignal.aborted &&
                    result.accepted &&
                    result.effect === "move" &&
                    result.targetWindowId !== state.windowId
                ) {
                    void controller.refreshAllPanes();
                }
            })
            .catch(() => {
                clearDraggingState();
            });
        return true;
    };

    return {
        clearDropHighlight,
        dispose() {
            disposed = true;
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
 * Resolves the active incoming transfer drop target at `(offer.localX, offer.localY)` across
 * Left drawer Trash, places/pinned/devices, `PINNED` pin zone, breadcrumbs, folder rows, and pane body.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {Readonly<WindowTransferOffer>} offer Host-normalized transfer offer.
 * @returns {ResolvedIncomingTarget | null}
 */
export function resolveIncomingTransferTarget(state, offer) {
    if (!offer || !isOfferCompatibleWithState(state, offer)) {
        return null;
    }
    const effect = resolveEffectiveOfferMode(offer);
    const meta = extractOfferMetadata(state, offer);
    const canDropDir = canAcceptDirectoryTransfer(state.capabilities, effect, meta.hasFolders);
    const readBoundingRect = state.ui.dom.readBoundingRect;

    const sidebarMatch = resolveSidebarTransferTarget(state, offer, effect, meta, canDropDir, readBoundingRect);
    if (sidebarMatch) {
        return sidebarMatch;
    }
    if (!canDropDir) {
        return null;
    }
    return resolvePaneTransferTarget(state, offer, effect, meta, readBoundingRect);
}

/**
 * Serializes and bounds outgoing `payload` entries under `MAX_PAYLOAD_BYTES` UTF-8 bytes.
 * @param {Array<Record<string, unknown>>} payloadEntries Full normalized entry list.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {string | null} vaultPath Active vault path when known.
 * @returns {{ entries: Array<Record<string, unknown>>, mode: "system" | "vault", vaultPath: string | null }}
 */
function buildBoundedPayload(payloadEntries, mode, vaultPath) {
    const full = { entries: payloadEntries, mode, vaultPath };
    if (measureUtf8Bytes(full) <= MAX_PAYLOAD_BYTES) {
        return full;
    }
    const trimmed = [];
    for (const item of payloadEntries) {
        trimmed.push(item);
        if (measureUtf8Bytes({ entries: trimmed, mode, vaultPath }) > MAX_PAYLOAD_BYTES) {
            trimmed.pop();
            break;
        }
    }
    return { entries: trimmed, mode, vaultPath };
}

/**
 * Serializes bounded same-plugin hover metadata (`< 32 KiB`) for accurate self/parent hit-testing.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Dragged entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {string | null} sourceDir Source directory path when known.
 * @returns {{ entries: Array<{ isDir: boolean, path: string }>, mode: "system" | "vault", sourceDir: string | null, truncated: boolean }}
 */
function buildBoundedSamePluginMeta(entries, mode, sourceDir) {
    const truncated = entries.length > MAX_SAME_PLUGIN_META_ENTRIES;
    const capped = truncated ? entries.slice(0, MAX_SAME_PLUGIN_META_ENTRIES) : entries;
    return {
        entries: capped.map((entry) => ({ isDir: entry.isDir, path: entry.path })),
        mode,
        sourceDir,
        truncated,
    };
}

/**
 * Builds standard transfer MIME types and payload entries for `cleanEntries`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} cleanEntries Non-trashed entries.
 * @returns {{ payloadEntries: Array<Record<string, unknown>>, types: Array<string> }}
 */
function buildTransferTypesAndEntries(state, cleanEntries) {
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
            types: [TRANSFER_TYPE_VAULT_FILES],
        };
    }
    const vaultPath = typeof state.activeVaultPath === "string" ? state.activeVaultPath : "";
    let allInVault = vaultPath.length > 0;
    const payloadEntries = [];
    for (const entry of cleanEntries) {
        const relativePath =
            vaultPath.length > 0 && !entry.isSymlink
                ? resolveVaultRelativePathFromSystemPath(entry.path, vaultPath)
                : null;
        if (relativePath === null) {
            allInVault = false;
        }
        payloadEntries.push({
            displayName: entry.name,
            entityId: entry.documentId,
            isDir: entry.isDir,
            kind: entry.isDir ? "folder" : "file",
            name: entry.name,
            path: entry.path,
            ...(relativePath !== null ? { relativePath } : {}),
        });
    }
    const types = allInVault
        ? [TRANSFER_TYPE_SYSTEM_FS, TRANSFER_TYPE_VAULT_FILES]
        : [TRANSFER_TYPE_SYSTEM_FS];
    return { payloadEntries, types };
}

/**
 * Returns true when `capabilities` allows dropping an offer with `effect` and `hasFolders` into a directory.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {"copy" | "move"} effect Effective transfer mode.
 * @param {boolean} hasFolders True when any dragged item is a folder.
 * @returns {boolean}
 */
function canAcceptDirectoryTransfer(capabilities, effect, hasFolders) {
    if (effect === "copy") {
        return capabilities.canCopy && !(hasFolders && capabilities.mode === "vault");
    }
    return capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder);
}

/**
 * Returns true when at least one folder in `candidatePaths` is unpinned and pins remain below 64.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<string>} candidatePaths Candidate folder paths.
 * @returns {boolean}
 */
function canPinDirectoryPaths(state, candidatePaths) {
    const pinnedPaths = state.config?.pinnedPaths ?? [];
    if (candidatePaths.length === 0 || pinnedPaths.length >= MAX_PINNED_PATHS) {
        return false;
    }
    const mode = state.capabilities.mode;
    const pinnedKeys = new Set(pinnedPaths.map((path) => normalizePathCompareKey(path, mode)));
    return candidatePaths.some((path) => !pinnedKeys.has(normalizePathCompareKey(path, mode)));
}

/**
 * Collects unique `"file"` / `"folder"` kind tags matching `app-docs` `hints.kinds` conventions.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Dragged entries.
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
 * Executes a validated incoming transfer drop against Pin, Trash, or directory move/copy.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   lifecycleSignal: AbortSignal,
 *   match: ResolvedIncomingTarget,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   transfer: Readonly<WindowTransferDropPayload>,
 * }} args Drop commit dependencies.
 * @returns {Promise<WindowDropCommitResult>}
 */
async function commitIncomingTransfer(args) {
    const { adapter, controller, lifecycleSignal, match, state, transfer } = args;
    const entries = await resolveDropPayloadEntries(adapter, state, transfer, lifecycleSignal);
    if (lifecycleSignal.aborted || entries.length === 0) {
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
 * Extracts normalized hover metadata from `offer.hints` and (when same-plugin) `offer.samePluginMeta`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<WindowTransferOffer>} offer Incoming offer.
 * @returns {OfferMetadata}
 */
function extractOfferMetadata(state, offer) {
    const hints = offer.hints && typeof offer.hints === "object" ? offer.hints : {};
    const kinds = Array.isArray(hints.kinds) ? hints.kinds : [];
    const hasFolders = hints.hasFolders === true || kinds.includes("folder");
    const allDirs = hints.allDirs === true || (kinds.length > 0 && kinds.every((item) => item === "folder"));
    /** @type {Array<string>} */
    const samePluginPaths = [];
    let samePluginMetaMatched = false;

    if (
        offer.isSamePlugin &&
        offer.samePluginMeta &&
        typeof offer.samePluginMeta === "object" &&
        offer.samePluginMeta.mode === state.capabilities.mode &&
        Array.isArray(offer.samePluginMeta.entries)
    ) {
        samePluginMetaMatched = true;
        for (const item of offer.samePluginMeta.entries) {
            if (item && typeof item === "object" && typeof item.path === "string" && item.path.length > 0) {
                samePluginPaths.push(item.path);
            }
        }
    }
    return { allDirs, hasFolders, samePluginMetaMatched, samePluginPaths };
}

/**
 * Searches `[data-sf-drop-dir]` elements inside `root` for a valid directory drop target at `(localX, localY)`.
 * @param {Element} root Container root to search.
 * @param {Readonly<WindowTransferOffer>} offer Transfer offer.
 * @param {"copy" | "move"} effect Resolved transfer mode.
 * @param {OfferMetadata} meta Extracted offer metadata.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @param {HTMLElement | null} [scrollContainer] Optional scroll container for viewport clipping and edge scroll.
 * @returns {ResolvedIncomingTarget | null}
 */
function findDropDirInContainer(root, offer, effect, meta, capabilities, readBoundingRect, scrollContainer = null) {
    const candidates = root.querySelectorAll("[data-sf-drop-dir]");
    const scrollClips = Boolean(
        scrollContainer &&
            (scrollContainer.scrollHeight > scrollContainer.clientHeight ||
                scrollContainer.scrollWidth > scrollContainer.clientWidth)
    );
    const clipRect = scrollClips ? readBoundingRect(scrollContainer) : null;
    for (const candidate of candidates) {
        const insideScroll = Boolean(scrollContainer && scrollContainer.contains(candidate));
        if (insideScroll && clipRect && !isPointInPositiveRect(clipRect, offer.localX, offer.localY)) {
            continue;
        }
        if (!isPointInPositiveRect(readBoundingRect(candidate), offer.localX, offer.localY)) {
            continue;
        }
        const targetPath = candidate.getAttribute("data-sf-drop-dir");
        if (
            targetPath === null ||
            !isValidOfferDirectoryTarget(targetPath, meta, effect, capabilities, false)
        ) {
            continue;
        }
        return {
            effect,
            element: candidate,
            isPaneBody: false,
            kind: "directory",
            label: effect === "copy" ? "Copy into folder" : "Move into folder",
            path: targetPath,
            scrollContainer: insideScroll ? scrollContainer : null,
        };
    }
    return null;
}

/**
 * Returns true when `offer` carries a transfer type compatible with `state.capabilities.mode`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<WindowTransferOffer>} offer Transfer offer.
 * @returns {boolean}
 */
function isOfferCompatibleWithState(state, offer) {
    if (!Array.isArray(offer.types) || offer.types.length === 0) {
        return false;
    }
    if (state.capabilities.mode === "vault") {
        return offer.types.includes(TRANSFER_TYPE_VAULT_FILES);
    }
    if (offer.types.includes(TRANSFER_TYPE_SYSTEM_FS)) {
        return true;
    }
    return (
        offer.types.includes(TRANSFER_TYPE_VAULT_FILES) &&
        typeof state.activeVaultPath === "string" &&
        isSafeSystemPath(state.activeVaultPath)
    );
}

/**
 * Returns true when `(pointerX, pointerY)` lies outside an overflowing Left sidebar viewport.
 * @param {import("./file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
 * @param {number} pointerX Local X coordinate.
 * @param {number} pointerY Local Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @returns {boolean}
 */
function isOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect) {
    const root = leftRefs?.root;
    if (!root || !(root.scrollHeight > root.clientHeight)) {
        return false;
    }
    return !isPointInPositiveRect(readBoundingRect(root), pointerX, pointerY);
}

/**
 * Returns true when `(pointerX, pointerY)` hits an existing pinned sidebar button.
 * @param {HTMLElement | null | undefined} pinnedList Pinned list container.
 * @param {number} pointerX Local X coordinate.
 * @param {number} pointerY Local Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @returns {boolean}
 */
function isOverExistingPinnedItem(pinnedList, pointerX, pointerY, readBoundingRect) {
    if (!pinnedList || pinnedList.hidden) {
        return false;
    }
    for (const node of pinnedList.querySelectorAll("[data-sf-pinned-path]")) {
        if (isPointInPositiveRect(readBoundingRect(node), pointerX, pointerY)) {
            return true;
        }
    }
    return false;
}

/**
 * Validates that `targetPath` is not a self/descendant drop or same-parent Move no-op.
 * @param {string} targetPath Candidate destination directory path.
 * @param {OfferMetadata} meta Extracted offer metadata.
 * @param {"copy" | "move"} effect Resolved transfer mode.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {boolean} requireDifferentParent When true, reject if `samePluginPaths` cannot prove a move changes parent.
 * @returns {boolean}
 */
function isValidOfferDirectoryTarget(targetPath, meta, effect, capabilities, requireDifferentParent) {
    if (!meta.samePluginMetaMatched || meta.samePluginPaths.length === 0) {
        return !requireDifferentParent;
    }
    const normalizedTarget = normalizePathCompareKey(targetPath, capabilities.mode);
    let hasActionable = false;
    for (const sourcePath of meta.samePluginPaths) {
        if (isSameOrDescendantPath(sourcePath, targetPath, capabilities.mode, capabilities.pathSeparator)) {
            return false;
        }
        if (effect === "copy") {
            hasActionable = true;
            continue;
        }
        const parentPath = getParentPath(sourcePath, capabilities.mode) ?? "";
        if (normalizePathCompareKey(parentPath, capabilities.mode) !== normalizedTarget) {
            hasActionable = true;
        }
    }
    return hasActionable;
}

/**
 * Measures UTF-8 JSON byte size of `value`.
 * @param {unknown} value JSON-serializable payload.
 * @returns {number}
 */
function measureUtf8Bytes(value) {
    const encoded = JSON.stringify(value);
    return UTF8_ENCODER ? UTF8_ENCODER.encode(encoded).byteLength : encoded.length * 3;
}

/**
 * Gently scrolls `scrollContainer` when the dragged pointer approaches its top or bottom edges.
 * @param {HTMLElement} scrollContainer Scrollable container.
 * @param {number} pointerY Local Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 */
function nudgeScrollContainerEdge(scrollContainer, pointerY, readBoundingRect) {
    const rect = readBoundingRect(scrollContainer);
    if (!rect || rect.height <= EDGE_SCROLL_MARGIN_PX * 2) {
        return;
    }
    if (pointerY - rect.top < EDGE_SCROLL_MARGIN_PX) {
        scrollContainer.scrollTop = Math.max(0, (scrollContainer.scrollTop ?? 0) - EDGE_SCROLL_STEP_PX);
    } else if (rect.bottom - pointerY < EDGE_SCROLL_MARGIN_PX) {
        const maxScroll = Math.max(0, (scrollContainer.scrollHeight ?? 0) - (scrollContainer.clientHeight ?? 0));
        scrollContainer.scrollTop = Math.min(maxScroll, (scrollContainer.scrollTop ?? 0) + EDGE_SCROLL_STEP_PX);
    }
}

/**
 * Resolves valid `ExplorerEntry` records from a committed transfer payload, statting paths in bounded chunks.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {Readonly<WindowTransferDropPayload>} transfer Committed transfer payload.
 * @param {AbortSignal} lifecycleSignal Window abort signal.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry>>}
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
    const candidates = collectValidatedDropCandidates(rawEntries, state, transfer.types);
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
        for (const item of batch) {
            if (item) {
                resolved.push(item);
            }
        }
    }
    return resolved;
}

/**
 * Extracts deduplicated validated drop candidate descriptors from `rawEntries`.
 * @param {ReadonlyArray<unknown>} rawEntries Untrusted payload entry list.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {ReadonlyArray<string>} types Declared transfer MIME types.
 * @returns {Array<{ entityId: string | null, isDir: boolean, name: string, path: string }>}
 */
function collectValidatedDropCandidates(rawEntries, state, types) {
    const mode = state.capabilities.mode;
    const seen = new Set();
    /** @type {Array<{ entityId: string | null, isDir: boolean, name: string, path: string }>} */
    const candidates = [];
    for (const raw of rawEntries) {
        if (!raw || typeof raw !== "object") {
            continue;
        }
        const record = /** @type {Record<string, unknown>} */ (raw);
        const resolvedPath = resolveSingleCandidatePath(record, state, types);
        if (!resolvedPath) {
            continue;
        }
        const key = normalizePathCompareKey(resolvedPath, mode);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const isDir = record.isDir === true || record.kind === "folder";
        const entityId = typeof record.entityId === "string" && record.entityId.length > 0 ? record.entityId : null;
        const name = extractBasename(resolvedPath);
        if (name.length > 0) {
            candidates.push({ entityId, isDir, name, path: resolvedPath });
        }
    }
    return candidates;
}

/**
 * Resolves one validated path in the active backend's path space from a transfer payload item.
 * @param {Record<string, unknown>} record Raw payload entry object.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {ReadonlyArray<string>} types Declared transfer MIME types.
 * @returns {string | null}
 */
function resolveSingleCandidatePath(record, state, types) {
    if (state.capabilities.mode === "vault") {
        const candidate =
            typeof record.relativePath === "string"
                ? record.relativePath
                : typeof record.path === "string"
                  ? record.path
                  : "";
        return isSafeVaultRelativePath(candidate) ? candidate : null;
    }
    if (types.includes(TRANSFER_TYPE_SYSTEM_FS) && typeof record.path === "string" && isSafeSystemPath(record.path)) {
        return record.path;
    }
    if (
        types.includes(TRANSFER_TYPE_VAULT_FILES) &&
        typeof record.relativePath === "string" &&
        isSafeVaultRelativePath(record.relativePath) &&
        typeof state.activeVaultPath === "string"
    ) {
        return resolveSystemPathFromVaultRelativePath(
            record.relativePath,
            state.activeVaultPath,
            state.capabilities.pathSeparator
        );
    }
    return null;
}

/**
 * Resolves the effective `"copy"` or `"move"` transfer mode permitted by `offer`.
 * @param {Readonly<WindowTransferOffer>} offer Transfer offer.
 * @returns {"copy" | "move"}
 */
function resolveEffectiveOfferMode(offer) {
    const allowed = Array.isArray(offer.allowedEffects) ? offer.allowedEffects : ["move"];
    if (offer.requestedEffect === "copy" && allowed.includes("copy")) {
        return "copy";
    }
    if (offer.requestedEffect === "move" && allowed.includes("move")) {
        return "move";
    }
    return allowed[0] === "copy" ? "copy" : "move";
}

/**
 * Computes permitted outgoing transfer effects for the active capabilities and dragged selection.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
    const supportsFolderCopy =
        typeof capabilities.canCopyFolder === "boolean"
            ? capabilities.canCopyFolder
            : capabilities.mode !== "vault";
    const canCopy = capabilities.canCopy && (!hasFolders || supportsFolderCopy);
    if (canMove) {
        effects.push("move");
    }
    if (canCopy) {
        effects.push("copy");
    }
    return effects;
}

/**
 * Resolves a drop target inside the mounted explorer pane (breadcrumbs, visible folders, then pane body).
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<WindowTransferOffer>} offer Incoming offer.
 * @param {"copy" | "move"} effect Effective transfer mode.
 * @param {OfferMetadata} meta Extracted offer metadata.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @returns {ResolvedIncomingTarget | null}
 */
function resolvePaneTransferTarget(state, offer, effect, meta, readBoundingRect) {
    const refs = state.pane.refs;
    if (!refs) {
        return null;
    }
    const scrollContainer = getPaneScrollContainer(refs);
    const dirMatch = findDropDirInContainer(
        refs.root, offer, effect, meta, state.capabilities, readBoundingRect, scrollContainer
    );
    if (dirMatch) {
        return dirMatch;
    }
    if (!isPointInPositiveRect(readBoundingRect(scrollContainer), offer.localX, offer.localY)) {
        return null;
    }
    const location = state.navigation.location;
    if (location.kind !== "directory") {
        return null;
    }
    const targetPath = getLocationPath(location);
    const sameWindowMoveGuard = offer.isSameWindow && effect === "move";
    if (!isValidOfferDirectoryTarget(targetPath, meta, effect, state.capabilities, sameWindowMoveGuard)) {
        return null;
    }
    return {
        effect,
        element: refs.body,
        isPaneBody: true,
        kind: "directory",
        label: effect === "copy" ? `Copy to ${location.title}` : `Move to ${location.title}`,
        path: targetPath,
        scrollContainer,
    };
}

/**
 * Resolves Trash, sidebar directory places, and `PINNED` drop zones inside the Left drawer.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Readonly<WindowTransferOffer>} offer Incoming offer.
 * @param {"copy" | "move"} effect Effective transfer mode.
 * @param {OfferMetadata} meta Extracted offer metadata.
 * @param {boolean} canDropDir True when directory transfer is allowed.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @returns {ResolvedIncomingTarget | null}
 */
function resolveSidebarTransferTarget(state, offer, effect, meta, canDropDir, readBoundingRect) {
    const leftRefs = state.leftRefs;
    if (!leftRefs || isOutsideOverflowingSidebar(leftRefs, offer.localX, offer.localY, readBoundingRect)) {
        return null;
    }
    if (state.capabilities.canTrash && offer.isSamePlugin && state.capabilities.mode === "system") {
        const trashNode = leftRefs.viewsList?.querySelector("[data-sf-drop-trash]");
        if (trashNode && isPointInPositiveRect(readBoundingRect(trashNode), offer.localX, offer.localY)) {
            return {
                effect: "move",
                element: trashNode,
                isPaneBody: false,
                kind: "trash",
                label: "Move to Trash",
                path: null,
                scrollContainer: null,
            };
        }
    }
    if (canDropDir) {
        for (const container of [leftRefs.placesList, leftRefs.pinnedList, leftRefs.devicesList]) {
            if (!container || container.hidden) {
                continue;
            }
            const dirMatch = findDropDirInContainer(
                container, offer, effect, meta, state.capabilities, readBoundingRect
            );
            if (dirMatch) {
                return dirMatch;
            }
        }
    }
    if (isOverExistingPinnedItem(leftRefs.pinnedList, offer.localX, offer.localY, readBoundingRect)) {
        return null;
    }
    if (offer.isSamePlugin && meta.allDirs && canPinDirectoryPaths(state, meta.samePluginPaths)) {
        for (const pinZone of [leftRefs.pinnedHeading, leftRefs.pinnedList]) {
            if (pinZone && !pinZone.hidden && isPointInPositiveRect(readBoundingRect(pinZone), offer.localX, offer.localY)) {
                return {
                    effect,
                    element: pinZone,
                    isPaneBody: false,
                    kind: "pin",
                    label: "Pin folder",
                    path: null,
                    scrollContainer: null,
                };
            }
        }
    }
    return null;
}

/**
 * @typedef {{
 *   allDirs: boolean,
 *   hasFolders: boolean,
 *   samePluginMetaMatched: boolean,
 *   samePluginPaths: Array<string>,
 * }} OfferMetadata
 */

/**
 * @typedef {{
 *   effect: "copy" | "move",
 *   element: Element | null,
 *   isPaneBody: boolean,
 *   kind: "directory" | "pin" | "trash",
 *   label: string,
 *   path: string | null,
 *   scrollContainer: HTMLElement | null,
 * }} ResolvedIncomingTarget
 */

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   lifecycleSignal: AbortSignal,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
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
 *       entries: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>,
 *       sourceElement: HTMLElement | null
 *   ) => boolean,
 * }} ExplorerTransferDragController
 */
