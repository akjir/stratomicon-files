// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure multi-selection, focus cursor, keyboard range extension, and marquee rectangle
 * hit-testing state machine for list, grid, and column file views.
 */

/**
 * Clears all selected items while preserving `cursorId` if desired.
 * @param {SelectionState} state Mutable selection state.
 * @param {{ keepCursor?: boolean }} [options] Optional cursor preservation flag.
 */
export function clearSelection(state, options = {}) {
    state.selectedIds.clear();
    state.anchorId = null;
    if (!options.keepCursor) {
        state.cursorId = null;
    }
}

/**
 * Normalizes two pointer corner coordinates into an axis-aligned rectangle.
 * @param {number} startX Drag start X coordinate.
 * @param {number} startY Drag start Y coordinate.
 * @param {number} currentX Current pointer X coordinate.
 * @param {number} currentY Current pointer Y coordinate.
 * @returns {SelectionRect}
 */
export function computeNormalizedRect(startX, startY, currentX, currentY) {
    const left = Math.min(startX, currentX);
    const right = Math.max(startX, currentX);
    const top = Math.min(startY, currentY);
    const bottom = Math.max(startY, currentY);
    return {
        bottom,
        height: bottom - top,
        left,
        right,
        top,
        width: right - left,
    };
}

/**
 * Creates a monomorphic per-pane selection state object.
 * @returns {SelectionState}
 */
export function createSelectionState() {
    return {
        anchorId: null,
        cursorId: null,
        selectedIds: new Set(),
    };
}

/**
 * Moves the focus cursor through `visibleIds` by `delta` (`Shift` extends, `Ctrl` preserves selection).
 * @param {SelectionState} state Mutable selection state.
 * @param {ReadonlyArray<string>} visibleIds Ordered visible item IDs.
 * @param {number} delta Index offset (or large signed value for Home/End).
 * @param {{ extend?: boolean, preserveSelection?: boolean }} [options] Keyboard modifier flags.
 * @returns {string | null}
 */
export function moveCursor(state, visibleIds, delta, options = {}) {
    if (visibleIds.length === 0) {
        clearSelection(state);
        return null;
    }
    const currentIndex = resolveCursorIndex(state, visibleIds);
    const rawTarget = currentIndex < 0 ? (delta >= 0 ? 0 : visibleIds.length - 1) : currentIndex + delta;
    const targetIndex = Math.max(0, Math.min(visibleIds.length - 1, rawTarget));
    const targetId = visibleIds[targetIndex];

    if (options.extend) {
        selectRange(state, visibleIds, targetId, false);
        return targetId;
    }
    if (options.preserveSelection) {
        state.cursorId = targetId;
        if (state.anchorId === null) {
            state.anchorId = targetId;
        }
        return targetId;
    }
    selectSingle(state, targetId);
    return targetId;
}

/**
 * Prunes any selected, cursor, or anchor IDs that no longer exist in `visibleIds`.
 * @param {SelectionState} state Mutable selection state.
 * @param {ReadonlyArray<string>} visibleIds Current visible item IDs.
 */
export function reconcileSelection(state, visibleIds) {
    const present = new Set(visibleIds);
    for (const id of [...state.selectedIds]) {
        if (!present.has(id)) {
            state.selectedIds.delete(id);
        }
    }
    if (state.cursorId !== null && !present.has(state.cursorId)) {
        const remainingSelected = visibleIds.find((id) => state.selectedIds.has(id));
        state.cursorId = remainingSelected ?? visibleIds[0] ?? null;
    }
    if (state.anchorId !== null && !present.has(state.anchorId)) {
        state.anchorId = state.cursorId;
    }
}

/**
 * Selects every ID in `visibleIds` (`Ctrl+A`).
 * @param {SelectionState} state Mutable selection state.
 * @param {ReadonlyArray<string>} visibleIds Ordered visible item IDs.
 */
export function selectAll(state, visibleIds) {
    state.selectedIds.clear();
    for (const id of visibleIds) {
        state.selectedIds.add(id);
    }
    if (visibleIds.length > 0) {
        state.anchorId = state.anchorId ?? visibleIds[0];
        state.cursorId = state.cursorId ?? visibleIds[visibleIds.length - 1];
    }
}

/**
 * Updates selection from an axis-aligned marquee rectangle intersecting item bounding rects.
 * @param {SelectionState} state Mutable selection state.
 * @param {ReadonlyArray<{ id: string, rect: { bottom: number, left: number, right: number, top: number } }>} itemRects Item geometry snapshots.
 * @param {{ bottom: number, left: number, right: number, top: number }} marqueeRect Normalized marquee bounds.
 * @param {boolean} additive When true, merges intersections into existing selection.
 */
export function selectByMarqueeRect(state, itemRects, marqueeRect, additive) {
    if (!additive) {
        state.selectedIds.clear();
    }
    let lastHit = null;
    for (const item of itemRects) {
        if (rectsIntersect(item.rect, marqueeRect)) {
            state.selectedIds.add(item.id);
            lastHit = item.id;
        }
    }
    if (lastHit !== null) {
        state.cursorId = lastHit;
        if (state.anchorId === null) {
            state.anchorId = lastHit;
        }
    }
}

/**
 * Selects an inclusive range between `state.anchorId` and `targetId` (`Shift+Click` / `Shift+Arrow`).
 * @param {SelectionState} state Mutable selection state.
 * @param {ReadonlyArray<string>} visibleIds Ordered visible item IDs.
 * @param {string} targetId Range endpoint ID.
 * @param {boolean} additive When true, preserves items selected outside the range.
 */
export function selectRange(state, visibleIds, targetId, additive) {
    const targetIndex = visibleIds.indexOf(targetId);
    if (targetIndex < 0) {
        return;
    }
    const anchorIndex = state.anchorId !== null ? visibleIds.indexOf(state.anchorId) : -1;
    const startAnchor = anchorIndex >= 0 ? anchorIndex : targetIndex;
    const from = Math.min(startAnchor, targetIndex);
    const to = Math.max(startAnchor, targetIndex);

    if (!additive) {
        state.selectedIds.clear();
    }
    for (let index = from; index <= to; index += 1) {
        state.selectedIds.add(visibleIds[index]);
    }
    state.anchorId = visibleIds[startAnchor];
    state.cursorId = targetId;
}

/**
 * Replaces the selection with a single `id` and sets both cursor and anchor to `id`.
 * @param {SelectionState} state Mutable selection state.
 * @param {string} id Item identifier.
 */
export function selectSingle(state, id) {
    state.selectedIds.clear();
    state.selectedIds.add(id);
    state.anchorId = id;
    state.cursorId = id;
}

/**
 * Toggles `id` membership (`Ctrl+Click` / `Ctrl+Space`) while moving cursor to `id`.
 * @param {SelectionState} state Mutable selection state.
 * @param {string} id Item identifier.
 */
export function toggleItem(state, id) {
    if (state.selectedIds.has(id)) {
        state.selectedIds.delete(id);
    } else {
        state.selectedIds.add(id);
    }
    state.cursorId = id;
    state.anchorId = id;
}

/**
 * Returns true when two axis-aligned rectangles overlap with positive area.
 * @param {{ bottom: number, left: number, right: number, top: number }} first First rectangle.
 * @param {{ bottom: number, left: number, right: number, top: number }} second Second rectangle.
 * @returns {boolean}
 */
function rectsIntersect(first, second) {
    return (
        first.left <= second.right &&
        first.right >= second.left &&
        first.top <= second.bottom &&
        first.bottom >= second.top
    );
}

/**
 * Resolves the active cursor index within `visibleIds`, falling back to the first visible selected item.
 * @param {SelectionState} state Selection state.
 * @param {ReadonlyArray<string>} visibleIds Ordered visible item IDs.
 * @returns {number}
 */
function resolveCursorIndex(state, visibleIds) {
    if (state.cursorId !== null) {
        const cursorIndex = visibleIds.indexOf(state.cursorId);
        if (cursorIndex >= 0) {
            return cursorIndex;
        }
    }
    if (state.selectedIds.size > 0) {
        return visibleIds.findIndex((id) => state.selectedIds.has(id));
    }
    return -1;
}

/**
 * @typedef {{
 *   bottom: number,
 *   height: number,
 *   left: number,
 *   right: number,
 *   top: number,
 *   width: number,
 * }} SelectionRect
 */

/**
 * @typedef {{
 *   anchorId: string | null,
 *   cursorId: string | null,
 *   selectedIds: Set<string>,
 * }} SelectionState
 */
