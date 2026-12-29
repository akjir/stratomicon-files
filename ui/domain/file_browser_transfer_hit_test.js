// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure DOM hit-testing, drop-target validation, capability gating, and edge-scroll helpers
 * for incoming host-brokered `STRAT-PLUGIN-024` cross-window transfers in `stratomicon-files`.
 */

import { MAX_PINNED_PATHS, supportsFolderCopy } from "./file_browser_constants.js";
import { isStrictAbsoluteSystemPath } from "./file_browser_path_security.js";
import {
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
} from "./file_browser_paths.js";
import { TRANSFER_MIME_SYSTEM_FS, TRANSFER_MIME_VAULT_FILES } from "./file_browser_transfer_codec.js";
import { isPointInPositiveRect } from "./file_browser_ui_helpers.js";

const EDGE_SCROLL_MARGIN_PX = 32;
const EDGE_SCROLL_STEP_PX = 16;

/**
 * Returns true when `capabilities` allows dropping an offer with `effect` and `hasFolders` into a directory.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @param {"copy" | "move"} effect Effective transfer mode.
 * @param {boolean} hasFolders True when any dragged item is a folder.
 * @returns {boolean}
 */
export function canAcceptDirectoryTransfer(capabilities, effect, hasFolders) {
    if (effect === "copy") {
        return capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
    }
    return capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder);
}

/**
 * Returns true when at least one folder in `candidatePaths` is unpinned and pins remain below 64.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<string>} candidatePaths Candidate folder paths.
 * @returns {boolean}
 */
export function canPinDirectoryPaths(state, candidatePaths) {
    const pinnedPaths = state.config?.pinnedPaths ?? [];
    if (candidatePaths.length === 0 || pinnedPaths.length >= MAX_PINNED_PATHS) {
        return false;
    }
    const mode = state.capabilities.mode;
    const pinnedKeys = new Set(pinnedPaths.map((path) => normalizePathCompareKey(path, mode)));
    return candidatePaths.some((path) => !pinnedKeys.has(normalizePathCompareKey(path, mode)));
}

/**
 * Gently scrolls `scrollContainer` when the dragged pointer approaches its top or bottom edges.
 * @param {HTMLElement} scrollContainer Scrollable container.
 * @param {number} pointerY Local Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 */
export function nudgeScrollContainerEdge(scrollContainer, pointerY, readBoundingRect) {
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
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
        if (targetPath === null || !isValidOfferDirectoryTarget(targetPath, meta, effect, capabilities, false)) {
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
        return offer.types.includes(TRANSFER_MIME_VAULT_FILES);
    }
    if (offer.types.includes(TRANSFER_MIME_SYSTEM_FS)) {
        return true;
    }
    return (
        offer.types.includes(TRANSFER_MIME_VAULT_FILES) &&
        isStrictAbsoluteSystemPath(state.activeVaultPath)
    );
}

/**
 * Returns true when `(pointerX, pointerY)` lies outside an overflowing Left sidebar viewport.
 * @param {import("../views/file_browser_chrome_view.js").LeftPanelRefs | null | undefined} leftRefs Sidebar DOM refs.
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
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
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
    const scrollContainer = refs.body;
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
            if (
                pinZone &&
                !pinZone.hidden &&
                isPointInPositiveRect(readBoundingRect(pinZone), offer.localX, offer.localY)
            ) {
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
