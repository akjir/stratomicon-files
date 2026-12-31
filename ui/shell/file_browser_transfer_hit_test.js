// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified DOM hit-testing, drop-target validation, capability gating, pin-reorder geometry,
 * and edge-scroll helpers shared by cross-window `STRAT-PLUGIN-024` transfers, local fallback
 * pointer drags, and external OS file drops in `stratomicon-files`.
 */

import { MAX_PINNED_PATHS, supportsFolderCopy } from "../domain/file_browser_constants.js";
import { isStrictAbsoluteSystemPath } from "../domain/file_browser_path_security.js";
import {
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
} from "../domain/file_browser_paths.js";
import { findVisibleEntry } from "../domain/file_browser_state.js";
import { TRANSFER_MIME_SYSTEM_FS, TRANSFER_MIME_VAULT_FILES } from "../domain/file_browser_transfer_codec.js";
import { isPointInPositiveRect } from "../domain/file_browser_ui_helpers.js";
import { getPaneScrollContainer } from "../views/file_browser_pane_content.js";

const EDGE_SCROLL_MARGIN_PX = 32;
const EDGE_SCROLL_STEP_PX = 16;
/** @type {WeakMap<ReadonlyArray<string>, { keys: Set<string>, length: number, mode: "system" | "vault" }>} */
const PINNED_KEYS_CACHE = new WeakMap();

/**
 * Returns true when at least one folder in `candidatePaths` is unpinned and pins remain below 64.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ReadonlyArray<string>} candidatePaths Candidate folder paths.
 * @returns {boolean}
 */
export function canPinDirectoryPaths(state, candidatePaths) {
    const pinnedPaths = state.config?.pinnedPaths ?? [];
    if (candidatePaths.length === 0 || pinnedPaths.length >= MAX_PINNED_PATHS) {
        return false;
    }
    const mode = state.capabilities.mode;
    const pinnedKeys = getNormalizedPinnedKeys(pinnedPaths, mode);
    return candidatePaths.some((path) => !pinnedKeys.has(normalizePathCompareKey(path, mode)));
}

/**
 * Returns true when every dragged item in a local fallback drag session is a live non-trashed
 * folder, pins stay below 64, and at least one dragged folder is unpinned.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {UiPointerDragSnapshot} session Active local drag session.
 * @returns {boolean}
 */
export function canLocalSessionPinFolders(state, session) {
    if (session.sourceZone !== "main" || session.items.length === 0) {
        return false;
    }
    const pinnedPaths = state.config?.pinnedPaths ?? [];
    if (pinnedPaths.length >= MAX_PINNED_PATHS) {
        return false;
    }
    const mode = state.capabilities.mode;
    const pinnedKeys = getNormalizedPinnedKeys(pinnedPaths, mode);
    let hasUnpinnedFolder = false;
    for (const itemPath of session.items) {
        const entry = findVisibleEntry(state.pane, itemPath);
        if (!entry || entry.isDir !== true || entry.trashId !== null) {
            return false;
        }
        if (!pinnedKeys.has(normalizePathCompareKey(entry.path, mode))) {
            hasUnpinnedFolder = true;
        }
    }
    return hasUnpinnedFolder;
}

/**
 * Finds the matching `[data-sf-drop-dir]` element inside `root` at `(pointerX, pointerY)` using an
 * `O(1)` `ownerDocument.elementFromPoint` fast path when available and falling back to a clipped
 * bounding-rect scan in test mocks without `elementFromPoint`.
 * @param {Element} root Container root to inspect.
 * @param {number} pointerX Local/viewport X coordinate.
 * @param {number} pointerY Local/viewport Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Bounding-rect reader.
 * @param {{
 *   alwaysClipScrollContainer?: boolean,
 *   isValidTarget?: ((targetPath: string) => boolean) | null,
 *   scrollContainer?: HTMLElement | null,
 * } | null} [options] Optional scroll clipping container and target-path validator.
 * @returns {{ element: Element, insideScroll: boolean, path: string } | null}
 */
export function findDropDirAtPoint(root, pointerX, pointerY, readBoundingRect, options = null) {
    if (!root || !Number.isFinite(pointerX) || !Number.isFinite(pointerY)) {
        return null;
    }
    const scrollContainer = options?.scrollContainer ?? null;
    const isValidTarget = typeof options?.isValidTarget === "function" ? options.isValidTarget : null;
    const scrollClips = Boolean(
        scrollContainer &&
            (options?.alwaysClipScrollContainer === true ||
                scrollContainer.scrollHeight > scrollContainer.clientHeight ||
                scrollContainer.scrollWidth > scrollContainer.clientWidth)
    );
    const clipRect = scrollClips ? readBoundingRect(scrollContainer) : null;
    const pointerInsideClip = !clipRect || isPointInPositiveRect(clipRect, pointerX, pointerY);
    if (scrollContainer === root && !pointerInsideClip) {
        return null;
    }

    const ownerDocument = /** @type {(Document & { elementFromPoint?: (x: number, y: number) => Element | null }) | null} */ (
        root.ownerDocument ?? null
    );
    if (typeof ownerDocument?.elementFromPoint === "function") {
        const hitElement = ownerDocument.elementFromPoint(pointerX, pointerY);
        const candidate = hitElement?.closest?.("[data-sf-drop-dir]") ?? null;
        if (!candidate || !root.contains(candidate)) {
            return null;
        }
        const insideScroll = Boolean(scrollContainer && scrollContainer.contains(candidate));
        if (insideScroll && !pointerInsideClip) {
            return null;
        }
        const targetPath = candidate.getAttribute("data-sf-drop-dir");
        if (targetPath === null || (isValidTarget && !isValidTarget(targetPath))) {
            return null;
        }
        return { element: candidate, insideScroll, path: targetPath };
    }

    for (const candidate of root.querySelectorAll("[data-sf-drop-dir]")) {
        const insideScroll = Boolean(scrollContainer && scrollContainer.contains(candidate));
        if (insideScroll && !pointerInsideClip) {
            continue;
        }
        if (!isPointInPositiveRect(readBoundingRect(candidate), pointerX, pointerY)) {
            continue;
        }
        const targetPath = candidate.getAttribute("data-sf-drop-dir");
        if (targetPath === null || (isValidTarget && !isValidTarget(targetPath))) {
            continue;
        }
        return { element: candidate, insideScroll, path: targetPath };
    }
    return null;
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
 * Resolves a hovered `[data-sf-drop-dir]` path inside `refs` for external OS file drops.
 * @param {import("../views/file_browser_pane_view.js").PaneDomRefs | null} refs Mounted pane DOM refs.
 * @param {number} clientX Pointer viewport X coordinate.
 * @param {number} clientY Pointer viewport Y coordinate.
 * @param {StratomiconUiDomApi["readBoundingRect"]} readBoundingRect Host bounding-rect helper.
 * @returns {string | null}
 */
export function resolveHoveredDropDirPath(refs, clientX, clientY, readBoundingRect) {
    if (!refs?.root || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
        return null;
    }
    const scrollContainer = getPaneScrollContainer(refs);
    const match = findDropDirAtPoint(refs.root, clientX, clientY, readBoundingRect, {
        alwaysClipScrollContainer: true,
        scrollContainer,
    });
    return match ? match.path : null;
}

/**
 * Resolves the active incoming transfer drop target at `(offer.localX, offer.localY)` across
 * Left drawer Trash, places/pinned/devices, `PINNED` pin zone, breadcrumbs, folder rows, and pane body.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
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
 * Resolves local pointer-drag targets (sidebar pin reordering and legacy fallback same-window drops
 * when host `windowShell.startDrag` is unavailable).
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {number} pointerX Viewport pointer X coordinate.
 * @param {number} pointerY Viewport pointer Y coordinate.
 * @param {UiPointerDragSnapshot} session Active local drag session.
 * @returns {UiResolvedDropTarget | null}
 */
export function resolveLocalPointerDropTarget(state, pointerX, pointerY, session) {
    const readBoundingRect = state.ui.dom.readBoundingRect;
    if (session.sourceZone === "sidebar-pins") {
        return resolvePinnedReorderTarget(
            state.leftRefs, pointerX, pointerY, session, state.capabilities, readBoundingRect
        );
    }
    const effect = session.mode === "copy" ? "copy" : "move";
    const canDropDir = canDropLocalSessionIntoDirectory(state, session, effect);
    const isValidTarget = (targetPath) =>
        isValidSourcePathsDirectoryTarget(session.items, targetPath, effect, state.capabilities);

    const sidebarTarget = resolveLocalSidebarDropTarget(
        state, pointerX, pointerY, session, effect, canDropDir, isValidTarget, readBoundingRect
    );
    if (sidebarTarget) {
        return sidebarTarget;
    }
    if (!canDropDir || !state.pane.refs) {
        return null;
    }
    const scrollContainer = getPaneScrollContainer(state.pane.refs);
    const dirMatch = findDropDirAtPoint(
        state.pane.refs.root,
        pointerX,
        pointerY,
        readBoundingRect,
        { isValidTarget, scrollContainer }
    );
    if (!dirMatch) {
        return null;
    }
    return {
        element: dirMatch.element,
        label: effect === "copy" ? "Copy into folder" : "Move into folder",
        scrollContainer: dirMatch.insideScroll ? scrollContainer : null,
        target: { kind: "directory", path: dirMatch.path },
    };
}

function canAcceptDirectoryTransfer(capabilities, effect, hasFolders) {
    if (effect === "copy") {
        return capabilities.canCopy && (!hasFolders || supportsFolderCopy(capabilities));
    }
    return capabilities.canWrite && (!hasFolders || capabilities.canMoveFolder);
}

function canDropLocalSessionIntoDirectory(state, session, effect) {
    const canDropBase = effect === "copy" ? state.capabilities.canCopy : state.capabilities.canWrite;
    if (!canDropBase) {
        return false;
    }
    let hasFolders = false;
    for (const itemPath of session.items) {
        if (findVisibleEntry(state.pane, itemPath)?.isDir) {
            hasFolders = true;
            break;
        }
    }
    return canAcceptDirectoryTransfer(state.capabilities, effect, hasFolders);
}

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

/** @returns {ResolvedIncomingTarget | null} */
function findDropDirForOffer(root, offer, effect, meta, capabilities, readBoundingRect, scrollContainer = null) {
    const match = findDropDirAtPoint(root, offer.localX, offer.localY, readBoundingRect, {
        isValidTarget: (targetPath) => isValidOfferDirectoryTarget(targetPath, meta, effect, capabilities, false),
        scrollContainer,
    });
    if (!match) {
        return null;
    }
    return {
        effect,
        element: match.element,
        isPaneBody: false,
        kind: /** @type {const} */ ("directory"),
        label: effect === "copy" ? "Copy into folder" : "Move into folder",
        path: match.path,
        scrollContainer: match.insideScroll ? scrollContainer : null,
    };
}

function findPinnedItemAtPoint(pinnedList, pointerX, pointerY, readBoundingRect) {
    if (!pinnedList || pinnedList.hidden) {
        return null;
    }
    const ownerDocument = /** @type {(Document & { elementFromPoint?: (x: number, y: number) => Element | null }) | null} */ (
        pinnedList.ownerDocument ?? null
    );
    if (typeof ownerDocument?.elementFromPoint === "function") {
        const candidate = ownerDocument.elementFromPoint(pointerX, pointerY)?.closest?.("[data-sf-pinned-path]") ?? null;
        return candidate && pinnedList.contains(candidate) ? candidate : null;
    }
    for (const candidate of pinnedList.querySelectorAll("[data-sf-pinned-path]")) {
        if (isPointInPositiveRect(readBoundingRect(candidate), pointerX, pointerY)) {
            return candidate;
        }
    }
    return null;
}

function getNormalizedPinnedKeys(pinnedPaths, mode) {
    const cached = PINNED_KEYS_CACHE.get(pinnedPaths);
    if (cached && cached.mode === mode && cached.length === pinnedPaths.length) {
        return cached.keys;
    }
    /** @type {Set<string>} */
    const keys = new Set();
    for (const path of pinnedPaths) {
        keys.add(normalizePathCompareKey(path, mode));
    }
    PINNED_KEYS_CACHE.set(pinnedPaths, { keys, length: pinnedPaths.length, mode });
    return keys;
}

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

function isOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect) {
    const root = leftRefs?.root;
    if (!root || !(root.scrollHeight > root.clientHeight)) {
        return false;
    }
    return !isPointInPositiveRect(readBoundingRect(root), pointerX, pointerY);
}

function isValidOfferDirectoryTarget(targetPath, meta, effect, capabilities, requireDifferentParent) {
    if (!meta.samePluginMetaMatched || meta.samePluginPaths.length === 0) {
        return !requireDifferentParent;
    }
    return isValidSourcePathsDirectoryTarget(meta.samePluginPaths, targetPath, effect, capabilities);
}

function isValidSourcePathsDirectoryTarget(sourcePaths, targetPath, effect, capabilities) {
    const normalizedTarget = normalizePathCompareKey(targetPath, capabilities.mode);
    let hasActionable = false;
    for (const sourcePath of sourcePaths) {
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

function resolveLocalSidebarDropTarget(
    state, pointerX, pointerY, session, effect, canDropDir, isValidTarget, readBoundingRect
) {
    const leftRefs = state.leftRefs;
    if (!leftRefs || isOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect)) {
        return null;
    }
    if (state.capabilities.canTrash) {
        const trashNode = leftRefs.viewsList?.querySelector("[data-sf-drop-trash]");
        if (trashNode && isPointInPositiveRect(readBoundingRect(trashNode), pointerX, pointerY)) {
            return { element: trashNode, label: "Move to Trash", target: { kind: "trash" } };
        }
    }
    if (canDropDir) {
        for (const container of [leftRefs.placesList, leftRefs.pinnedList, leftRefs.devicesList]) {
            if (!container || container.hidden) {
                continue;
            }
            const dirMatch = findDropDirAtPoint(container, pointerX, pointerY, readBoundingRect, { isValidTarget });
            if (dirMatch) {
                return {
                    element: dirMatch.element,
                    label: effect === "copy" ? "Copy into folder" : "Move into folder",
                    scrollContainer: null,
                    target: { kind: "directory", path: dirMatch.path },
                };
            }
        }
    }
    if (findPinnedItemAtPoint(leftRefs.pinnedList, pointerX, pointerY, readBoundingRect) !== null) {
        return null;
    }
    if (canLocalSessionPinFolders(state, session)) {
        for (const pinZone of [leftRefs.pinnedHeading, leftRefs.pinnedList]) {
            if (pinZone && !pinZone.hidden && isPointInPositiveRect(readBoundingRect(pinZone), pointerX, pointerY)) {
                return { element: pinZone, label: "Pin folder", target: { kind: "pin" } };
            }
        }
    }
    return null;
}

/** @returns {ResolvedIncomingTarget | null} */
function resolvePaneTransferTarget(state, offer, effect, meta, readBoundingRect) {
    const refs = state.pane.refs;
    if (!refs) {
        return null;
    }
    const scrollContainer = refs.body;
    const dirMatch = findDropDirForOffer(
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
        kind: /** @type {const} */ ("directory"),
        label: effect === "copy" ? `Copy to ${location.title}` : `Move to ${location.title}`,
        path: targetPath,
        scrollContainer,
    };
}

function resolvePinnedReorderTarget(leftRefs, pointerX, pointerY, session, capabilities, readBoundingRect) {
    if (
        !leftRefs?.pinnedList ||
        leftRefs.pinnedList.hidden ||
        isOutsideOverflowingSidebar(leftRefs, pointerX, pointerY, readBoundingRect)
    ) {
        return null;
    }
    const draggedPath = typeof session.items?.[0] === "string" ? session.items[0] : "";
    if (draggedPath.length === 0) {
        return null;
    }
    const normalizedDragged = normalizePathCompareKey(draggedPath, capabilities.mode);
    const candidate = findPinnedItemAtPoint(leftRefs.pinnedList, pointerX, pointerY, readBoundingRect);
    if (!candidate) {
        return null;
    }
    const candidatePath = candidate.getAttribute("data-sf-pinned-path");
    if (!candidatePath || normalizePathCompareKey(candidatePath, capabilities.mode) === normalizedDragged) {
        return null;
    }
    const rect = readBoundingRect(candidate);
    if (!isPointInPositiveRect(rect, pointerX, pointerY)) {
        return null;
    }
    const position = pointerY < rect.top + rect.height / 2 ? "before" : "after";
    return {
        element: candidate,
        label: "Reorder pin",
        target: { kind: "reorder-pin", path: candidatePath, position },
    };
}

/** @returns {ResolvedIncomingTarget | null} */
function resolveSidebarTransferTarget(state, offer, effect, meta, canDropDir, readBoundingRect) {
    const leftRefs = state.leftRefs;
    if (!leftRefs || isOutsideOverflowingSidebar(leftRefs, offer.localX, offer.localY, readBoundingRect)) {
        return null;
    }
    if (state.capabilities.canTrash && offer.isSamePlugin && state.capabilities.mode === "system") {
        const trashNode = leftRefs.viewsList?.querySelector("[data-sf-drop-trash]");
        if (trashNode && isPointInPositiveRect(readBoundingRect(trashNode), offer.localX, offer.localY)) {
            return {
                effect: /** @type {const} */ ("move"),
                element: trashNode,
                isPaneBody: false,
                kind: /** @type {const} */ ("trash"),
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
            const dirMatch = findDropDirForOffer(
                container, offer, effect, meta, state.capabilities, readBoundingRect
            );
            if (dirMatch) {
                return dirMatch;
            }
        }
    }
    if (findPinnedItemAtPoint(leftRefs.pinnedList, offer.localX, offer.localY, readBoundingRect) !== null) {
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
                    kind: /** @type {const} */ ("pin"),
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
