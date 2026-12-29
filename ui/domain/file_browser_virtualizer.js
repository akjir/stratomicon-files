// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Windowed virtualization geometry, responsive 2D Grid column/delta math, viewport-scaled
 * page stepping, and lifecycle-managed pane virtualizer controller for `stratomicon-files`.
 */

/**
 * @typedef {"grid" | "list"} VirtualizerViewMode
 */

/**
 * @typedef {{
 *   columnsPerRow?: number,
 *   index: number,
 *   scrollTop?: number,
 *   viewMode?: VirtualizerViewMode,
 *   viewportHeight?: number,
 * }} RowScrollTargetOptions
 */

/**
 * @typedef {{
 *   columnsPerRow?: number,
 *   overscanRows?: number,
 *   scrollTop?: number,
 *   totalCount: number,
 *   viewMode?: VirtualizerViewMode,
 *   viewportHeight?: number,
 * }} VirtualWindowOptions
 */

/**
 * @typedef {{
 *   bottomSpacerPx: number,
 *   columnsPerRow: number,
 *   endIndex: number,
 *   rowHeightPx: number,
 *   startIndex: number,
 *   topSpacerPx: number,
 *   totalRows: number,
 * }} VirtualWindowState
 */

/**
 * @typedef {{
 *   globalObject?: Record<string, unknown>,
 *   initialScrollTop?: number,
 *   onRenderWindow: (windowState: VirtualWindowState) => void,
 *   readBoundingRect: StratomiconUiDomApi["readBoundingRect"],
 *   scrollContainer: HTMLElement,
 *   totalCount: number,
 *   viewMode: VirtualizerViewMode,
 * }} PaneVirtualizerOptions
 */

/**
 * @typedef {{
 *   dispose: () => void,
 *   ensureIndexVisible: (index: number) => boolean,
 *   getColumnsPerRow: () => number,
 *   getPageStepCount: () => number,
 *   getRenderedRange: () => { endIndex: number, startIndex: number },
 *   isVirtualized: () => boolean,
 *   setTotalCount: (nextTotalCount: number) => void,
 *   updateWindow: (force?: boolean, overrideScrollTop?: number) => boolean,
 * }} PaneVirtualizerController
 */

export const GRID_COL_GAP_PX = 14;
export const GRID_MIN_COL_WIDTH_PX = 144;
export const GRID_PADDING_X_PX = 40;
export const GRID_PADDING_Y_PX = 36;
export const GRID_ROW_HEIGHT_PX = 192;
export const LIST_HEADER_HEIGHT_PX = 32;
export const LIST_ROW_HEIGHT_PX = 31;
export const VIRTUALIZE_OVERSCAN_ROWS = 6;
export const VIRTUALIZE_THRESHOLD = 200;

const DEFAULT_PAGE_STEP_FALLBACK = 10;
const DEFAULT_VIEWPORT_ROW_MULTIPLIER = 16;
const GRID_TOP_OFFSET_PX = GRID_PADDING_Y_PX / 2;

/**
 * Computes the number of CSS Grid columns that fit inside `containerWidth` matching `.sf-grid-view`.
 * @param {number} containerWidth Measured scroll container width in pixels.
 * @returns {number}
 */
export function computeGridColumnCount(containerWidth) {
    if (typeof containerWidth !== "number" || !Number.isFinite(containerWidth) || containerWidth <= 0) {
        return 1;
    }
    const innerWidth = Math.max(0, containerWidth - GRID_PADDING_X_PX);
    const columnSpanPx = GRID_MIN_COL_WIDTH_PX + GRID_COL_GAP_PX;
    return Math.max(1, Math.floor((innerWidth + GRID_COL_GAP_PX) / columnSpanPx));
}

/**
 * Computes the vertical cursor index delta for 2D Grid ArrowUp/ArrowDown navigation.
 * @param {number} currentIndex Current cursor index (`-1` when no cursor is active).
 * @param {number} totalCount Total visible entry count.
 * @param {number} columnsPerRow Rendered grid columns per row.
 * @param {number} direction Vertical move direction (`-1` up, `+1` down).
 * @returns {number}
 */
export function computeGridVerticalDelta(currentIndex, totalCount, columnsPerRow, direction) {
    if (typeof totalCount !== "number" || !Number.isFinite(totalCount) || totalCount <= 0) {
        return 0;
    }
    if (typeof direction !== "number" || !Number.isFinite(direction) || direction === 0) {
        return 0;
    }
    const stepDirection = direction > 0 ? 1 : -1;
    if (typeof currentIndex !== "number" || !Number.isFinite(currentIndex) || currentIndex < 0) {
        return stepDirection;
    }
    return stepDirection * normalizeColumnsPerRow(columnsPerRow);
}

/**
 * Computes the number of items to advance on `PageUp`/`PageDown` for the current viewport height and view mode.
 * @param {{
 *   columnsPerRow?: number,
 *   viewMode?: VirtualizerViewMode,
 *   viewportHeight?: number,
 * }} [options] Viewport geometry options.
 * @returns {number}
 */
export function computePageStepCount(options = {}) {
    const safeOptions = options ?? {};
    const viewportHeight = safeOptions.viewportHeight;
    if (typeof viewportHeight !== "number" || !Number.isFinite(viewportHeight) || viewportHeight <= 0) {
        return DEFAULT_PAGE_STEP_FALLBACK;
    }
    const viewMode = normalizeViewMode(safeOptions.viewMode);
    if (viewMode === "grid") {
        const safeColumnsPerRow = normalizeColumnsPerRow(safeOptions.columnsPerRow);
        const rowsPerPage = Math.max(
            1,
            Math.floor(Math.max(GRID_ROW_HEIGHT_PX, viewportHeight) / GRID_ROW_HEIGHT_PX)
        );
        return rowsPerPage * safeColumnsPerRow;
    }
    const effectiveHeight = Math.max(LIST_ROW_HEIGHT_PX, viewportHeight - LIST_HEADER_HEIGHT_PX);
    return Math.max(1, Math.floor(effectiveHeight / LIST_ROW_HEIGHT_PX));
}

/**
 * Computes the target `scrollTop` required to bring `index` fully inside the viewport, or `null` if already visible.
 * @param {RowScrollTargetOptions} options Row scroll geometry options.
 * @returns {number | null}
 */
export function computeRowScrollTarget(options) {
    /** @type {RowScrollTargetOptions} */
    const safeOptions = options ?? { index: -1 };
    const rawIndex = safeOptions.index;
    if (typeof rawIndex !== "number" || !Number.isFinite(rawIndex) || rawIndex < 0) {
        return null;
    }
    const viewMode = normalizeViewMode(safeOptions.viewMode);
    const safeColumnsPerRow = viewMode === "grid" ? normalizeColumnsPerRow(safeOptions.columnsPerRow) : 1;
    const rowHeightPx = resolveRowHeightPx(viewMode);
    const topOffsetPx = resolveTopOffsetPx(viewMode);
    const rowIndex = Math.floor(Math.floor(rawIndex) / safeColumnsPerRow);
    const itemTop = topOffsetPx + rowIndex * rowHeightPx;
    const itemBottom = itemTop + rowHeightPx;

    const stickyTopPx = viewMode === "list" ? LIST_HEADER_HEIGHT_PX : 0;
    const viewportHeight = safeOptions.viewportHeight;
    if (typeof viewportHeight !== "number" || !Number.isFinite(viewportHeight) || viewportHeight <= 0) {
        return Math.max(0, itemTop - stickyTopPx);
    }
    const rawScrollTop = safeOptions.scrollTop;
    const safeScrollTop = typeof rawScrollTop === "number" && Number.isFinite(rawScrollTop) && rawScrollTop > 0
        ? rawScrollTop
        : 0;
    if (itemTop < safeScrollTop + stickyTopPx) {
        return Math.max(0, itemTop - stickyTopPx);
    }
    if (itemBottom > safeScrollTop + viewportHeight) {
        return Math.min(Math.max(0, itemBottom - viewportHeight), Math.max(0, itemTop - stickyTopPx));
    }
    return null;
}

/**
 * Computes the active virtualized item slice and top/bottom spacer heights for a pane viewport.
 * @param {VirtualWindowOptions} options Virtual window geometry inputs.
 * @returns {VirtualWindowState}
 */
export function computeVirtualWindow(options) {
    /** @type {VirtualWindowOptions} */
    const safeOptions = options ?? { totalCount: 0 };
    const viewMode = normalizeViewMode(safeOptions.viewMode);
    const safeColumnsPerRow = viewMode === "grid" ? normalizeColumnsPerRow(safeOptions.columnsPerRow) : 1;
    const rowHeightPx = resolveRowHeightPx(viewMode);
    const safeTotalCount = normalizeNonNegativeInteger(safeOptions.totalCount, 0);

    if (safeTotalCount === 0) {
        return {
            bottomSpacerPx: 0,
            columnsPerRow: safeColumnsPerRow,
            endIndex: 0,
            rowHeightPx,
            startIndex: 0,
            topSpacerPx: 0,
            totalRows: 0,
        };
    }

    const topOffsetPx = resolveTopOffsetPx(viewMode);
    const totalRows = Math.ceil(safeTotalCount / safeColumnsPerRow);
    const rawScrollTop = safeOptions.scrollTop;
    const safeScrollTop = Math.max(
        0,
        (typeof rawScrollTop === "number" && Number.isFinite(rawScrollTop) ? rawScrollTop : 0) - topOffsetPx
    );
    const rawViewportHeight = safeOptions.viewportHeight;
    const safeViewportHeight =
        typeof rawViewportHeight === "number" && Number.isFinite(rawViewportHeight) && rawViewportHeight > 0
            ? rawViewportHeight
            : rowHeightPx * DEFAULT_VIEWPORT_ROW_MULTIPLIER;
    const overscan = normalizeNonNegativeInteger(safeOptions.overscanRows, VIRTUALIZE_OVERSCAN_ROWS);

    const visibleRowCount = Math.max(1, Math.ceil(safeViewportHeight / rowHeightPx));
    const maxFirstRow = Math.max(0, totalRows - visibleRowCount);
    const firstVisibleRow = Math.min(maxFirstRow, Math.floor(safeScrollTop / rowHeightPx));
    const lastVisibleRowExclusive = Math.min(
        totalRows,
        Math.max(firstVisibleRow + 1, Math.ceil((safeScrollTop + safeViewportHeight) / rowHeightPx))
    );
    const startRow = Math.max(0, firstVisibleRow - overscan);
    const endRow = Math.min(totalRows, lastVisibleRowExclusive + overscan);

    return {
        bottomSpacerPx: Math.max(0, (totalRows - endRow) * rowHeightPx),
        columnsPerRow: safeColumnsPerRow,
        endIndex: Math.min(safeTotalCount, endRow * safeColumnsPerRow),
        rowHeightPx,
        startIndex: Math.min(safeTotalCount, startRow * safeColumnsPerRow),
        topSpacerPx: startRow * rowHeightPx,
        totalRows,
    };
}

/**
 * Creates a lifecycle-managed pane virtualizer handling scroll throttling, resize observation,
 * and batched DOM read-before-write window updates.
 * @param {PaneVirtualizerOptions} options Virtualizer configuration and callbacks.
 * @returns {PaneVirtualizerController}
 */
export function createPaneVirtualizer(options) {
    const globalObject = options.globalObject ?? null;
    const onRenderWindow = typeof options.onRenderWindow === "function" ? options.onRenderWindow : null;
    const readBoundingRect = options.readBoundingRect;
    const scrollContainer = options.scrollContainer;
    let safeTotalCount = normalizeNonNegativeInteger(options.totalCount, 0);
    const viewMode = normalizeViewMode(options.viewMode);
    let virtualized = safeTotalCount > VIRTUALIZE_THRESHOLD;

    const requestFrame =
        typeof globalObject?.requestAnimationFrame === "function"
            ? /** @type {(callback: FrameRequestCallback) => number} */ (globalObject.requestAnimationFrame)
            : null;
    const cancelFrame =
        typeof globalObject?.cancelAnimationFrame === "function"
            ? /** @type {(handle: number) => void} */ (globalObject.cancelAnimationFrame)
            : null;

    const rawInitialScrollTop = options.initialScrollTop;
    let disposed = false;
    /** @type {VirtualWindowState | null} */
    let lastWindow = null;
    /** @type {AbortController | null} */
    let observerAbortController = null;
    /** @type {number | null} */
    let pendingInitialScrollTop =
        typeof rawInitialScrollTop === "number" && Number.isFinite(rawInitialScrollTop) && rawInitialScrollTop > 0
            ? rawInitialScrollTop
            : null;
    /** @type {ResizeObserver | null} */
    let resizeObserver = null;
    /** @type {number | null} */
    let scheduledFrameId = null;

    /**
     * Applies a virtual window from already-measured scroll offset and viewport dimensions without extra layout reads.
     * @param {number} scrollTop Effective vertical scroll offset in pixels.
     * @param {{ height: number, width: number }} dimensions Measured scroll container bounds.
     * @param {boolean} force When true, emits `onRenderWindow` even if the computed window is unchanged.
     * @returns {boolean}
     */
    function applyWindowForMetrics(scrollTop, dimensions, force) {
        pendingInitialScrollTop = null;
        const columnsPerRow = viewMode === "grid" ? computeGridColumnCount(dimensions.width) : 1;
        const windowState = virtualized
            ? computeVirtualWindow({
                  columnsPerRow,
                  overscanRows: VIRTUALIZE_OVERSCAN_ROWS,
                  scrollTop,
                  totalCount: safeTotalCount,
                  viewMode,
                  viewportHeight: dimensions.height,
              })
            : buildUnvirtualizedWindow(safeTotalCount, columnsPerRow, viewMode);

        if (!force && isSameWindowState(lastWindow, windowState)) {
            return false;
        }
        lastWindow = windowState;
        if (onRenderWindow) {
            onRenderWindow(windowState);
        }
        return true;
    }

    /**
     * Reads scroll position and viewport bounds once and invokes `onRenderWindow` when the window changes.
     * @param {boolean} [force] When true, emits `onRenderWindow` even if the computed window is unchanged.
     * @param {number} [overrideScrollTop] Optional explicit scroll offset used instead of reading `scrollContainer.scrollTop`.
     * @returns {boolean}
     */
    function updateWindow(force = false, overrideScrollTop) {
        if (disposed) {
            return false;
        }
        const hasOverride =
            typeof overrideScrollTop === "number" && Number.isFinite(overrideScrollTop) && overrideScrollTop >= 0;
        let scrollTop = hasOverride ? overrideScrollTop : readScrollTop(scrollContainer);
        if (!hasOverride && pendingInitialScrollTop !== null && lastWindow === null && scrollTop === 0) {
            scrollTop = pendingInitialScrollTop;
        }
        const dimensions = measureContainerDimensions(scrollContainer, readBoundingRect);
        if (!force && lastWindow !== null && dimensions.width === 0 && dimensions.height === 0) {
            return false;
        }
        return applyWindowForMetrics(scrollTop, dimensions, force);
    }

    /**
     * Coalesces high-frequency scroll and resize events onto a single animation frame when available.
     */
    function scheduleWindowUpdate() {
        if (disposed) {
            return;
        }
        if (!requestFrame) {
            updateWindow(false);
            return;
        }
        if (scheduledFrameId !== null) {
            return;
        }
        let frameHandled = false;
        const frameId = requestFrame.call(globalObject, () => {
            frameHandled = true;
            scheduledFrameId = null;
            if (!disposed) {
                updateWindow(false);
            }
        });
        scheduledFrameId = frameHandled ? null : frameId;
    }

    /**
     * Scrolls the container so `index` is inside the visible viewport and updates the rendered window.
     * @param {number} index Target entry index.
     * @returns {boolean}
     */
    function ensureIndexVisible(index) {
        if (disposed || typeof index !== "number" || !Number.isFinite(index)) {
            return false;
        }
        const normalizedIndex = Math.floor(index);
        if (normalizedIndex < 0 || normalizedIndex >= safeTotalCount) {
            return false;
        }
        const scrollTop = readScrollTop(scrollContainer);
        const dimensions = measureContainerDimensions(scrollContainer, readBoundingRect);
        const columnsPerRow = viewMode === "grid" ? computeGridColumnCount(dimensions.width) : 1;
        const targetScrollTop = computeRowScrollTarget({
            columnsPerRow,
            index: normalizedIndex,
            scrollTop,
            viewMode,
            viewportHeight: dimensions.height,
        });
        if (targetScrollTop !== null) {
            if (scrollContainer) {
                scrollContainer.scrollTop = targetScrollTop;
            }
            applyWindowForMetrics(targetScrollTop, dimensions, false);
            return true;
        }
        if (
            virtualized &&
            (!lastWindow || normalizedIndex < lastWindow.startIndex || normalizedIndex >= lastWindow.endIndex)
        ) {
            return applyWindowForMetrics(scrollTop, dimensions, false);
        }
        return false;
    }

    /**
     * Cancels any queued animation frame, scroll listener, and resize observer without disposing the controller.
     */
    function detachObservers() {
        if (observerAbortController !== null) {
            observerAbortController.abort();
            observerAbortController = null;
        }
        if (scheduledFrameId !== null) {
            const pendingFrameId = scheduledFrameId;
            scheduledFrameId = null;
            if (cancelFrame) {
                cancelFrame.call(globalObject, pendingFrameId);
            }
        }
        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }
    }

    /**
     * Ensures scroll listening and resize observation match the current `virtualized` state.
     */
    function syncObservers() {
        if (disposed || !virtualized) {
            detachObservers();
            return;
        }
        if (observerAbortController !== null) {
            return;
        }
        const nextAbortController = new AbortController();
        observerAbortController = nextAbortController;
        const attachedObserver = attachVirtualizerObservers(
            scrollContainer,
            globalObject,
            nextAbortController.signal,
            scheduleWindowUpdate
        );
        if (disposed || !virtualized || observerAbortController !== nextAbortController) {
            attachedObserver?.disconnect();
            nextAbortController.abort();
        } else {
            resizeObserver = attachedObserver;
        }
    }

    /**
     * Disposes scroll listeners, pending animation frames, and resize observers idempotently.
     */
    function dispose() {
        if (disposed) {
            return;
        }
        disposed = true;
        detachObservers();
    }

    syncObservers();

    return {
        dispose,
        ensureIndexVisible,
        getColumnsPerRow() {
            if (viewMode !== "grid") {
                return 1;
            }
            const dimensions = measureContainerDimensions(scrollContainer, readBoundingRect);
            return computeGridColumnCount(dimensions.width);
        },
        getPageStepCount() {
            const dimensions = measureContainerDimensions(scrollContainer, readBoundingRect);
            const columnsPerRow = viewMode === "grid" ? computeGridColumnCount(dimensions.width) : 1;
            return computePageStepCount({
                columnsPerRow,
                viewMode,
                viewportHeight: dimensions.height,
            });
        },
        getRenderedRange() {
            if (!lastWindow) {
                return { endIndex: 0, startIndex: 0 };
            }
            return { endIndex: lastWindow.endIndex, startIndex: lastWindow.startIndex };
        },
        isVirtualized() {
            return virtualized;
        },
        setTotalCount(nextTotalCount) {
            if (disposed) {
                return;
            }
            safeTotalCount = normalizeNonNegativeInteger(nextTotalCount, 0);
            const nextVirtualized = safeTotalCount > VIRTUALIZE_THRESHOLD;
            if (nextVirtualized !== virtualized) {
                virtualized = nextVirtualized;
                syncObservers();
            }
            lastWindow = null;
        },
        updateWindow,
    };
}

/**
 * Measures a scroll container's width and height safely without returning `NaN`, preferring finite
 * positive `clientWidth`/`clientHeight` before falling back to `readBoundingRect(scrollContainer)`.
 * @param {HTMLElement | null | undefined} scrollContainer Target scroll container element.
 * @param {StratomiconUiDomApi["readBoundingRect"] | null | undefined} readBoundingRect Host bounding-rect helper.
 * @returns {{ height: number, width: number }}
 */
export function measureContainerDimensions(scrollContainer, readBoundingRect) {
    if (!scrollContainer || typeof scrollContainer !== "object") {
        return { height: 0, width: 0 };
    }
    const rawClientWidth = scrollContainer.clientWidth;
    const rawClientHeight = scrollContainer.clientHeight;
    let width = typeof rawClientWidth === "number" && Number.isFinite(rawClientWidth) && rawClientWidth > 0
        ? rawClientWidth
        : 0;
    let height = typeof rawClientHeight === "number" && Number.isFinite(rawClientHeight) && rawClientHeight > 0
        ? rawClientHeight
        : 0;

    if ((width > 0 && height > 0) || typeof readBoundingRect !== "function") {
        return { height, width };
    }
    const boundingRect = readBoundingRect(scrollContainer);
    if (!boundingRect || typeof boundingRect !== "object") {
        return { height, width };
    }
    if (width === 0 && Number.isFinite(boundingRect.width) && boundingRect.width > 0) {
        width = boundingRect.width;
    }
    if (height === 0 && Number.isFinite(boundingRect.height) && boundingRect.height > 0) {
        height = boundingRect.height;
    }
    return { height, width };
}

/**
 * Attaches passive scroll listening and optional `ResizeObserver` observation for virtualized panes.
 * @param {HTMLElement | null | undefined} scrollContainer Observed scroll container.
 * @param {Record<string, unknown> | null} globalObject Injected browser/test global object.
 * @param {AbortSignal} signal Lifecycle abort signal.
 * @param {() => void} onSchedule Scheduled window update trigger.
 * @returns {ResizeObserver | null}
 */
function attachVirtualizerObservers(scrollContainer, globalObject, signal, onSchedule) {
    if (!scrollContainer) {
        return null;
    }
    if (typeof scrollContainer.addEventListener === "function") {
        scrollContainer.addEventListener("scroll", onSchedule, { passive: true, signal });
    }
    if (typeof globalObject?.ResizeObserver !== "function") {
        return null;
    }
    const ResizeObserverConstructor = /** @type {typeof ResizeObserver} */ (globalObject.ResizeObserver);
    const resizeObserver = new ResizeObserverConstructor(() => {
        onSchedule();
    });
    resizeObserver.observe(scrollContainer);
    return resizeObserver;
}

/**
 * Builds the monomorphic full-range `VirtualWindowState` used when entry counts stay below virtualization threshold.
 * @param {number} totalCount Normalized non-negative entry count.
 * @param {number} columnsPerRow Normalized columns per row.
 * @param {VirtualizerViewMode} viewMode Active pane view mode.
 * @returns {VirtualWindowState}
 */
function buildUnvirtualizedWindow(totalCount, columnsPerRow, viewMode) {
    return {
        bottomSpacerPx: 0,
        columnsPerRow,
        endIndex: totalCount,
        rowHeightPx: resolveRowHeightPx(viewMode),
        startIndex: 0,
        topSpacerPx: 0,
        totalRows: totalCount === 0 ? 0 : Math.ceil(totalCount / columnsPerRow),
    };
}

/**
 * Returns true when `previousWindow` and `nextWindow` represent identical rendered bounds and spacers.
 * @param {VirtualWindowState | null} previousWindow Previously emitted window state.
 * @param {VirtualWindowState} nextWindow Candidate next window state.
 * @returns {boolean}
 */
function isSameWindowState(previousWindow, nextWindow) {
    return (
        previousWindow !== null &&
        previousWindow.startIndex === nextWindow.startIndex &&
        previousWindow.endIndex === nextWindow.endIndex &&
        previousWindow.columnsPerRow === nextWindow.columnsPerRow &&
        previousWindow.topSpacerPx === nextWindow.topSpacerPx &&
        previousWindow.bottomSpacerPx === nextWindow.bottomSpacerPx
    );
}

/**
 * Normalizes a column count to a finite integer of at least `1`.
 * @param {unknown} columnsPerRow Raw column count input.
 * @returns {number}
 */
function normalizeColumnsPerRow(columnsPerRow) {
    if (typeof columnsPerRow !== "number" || !Number.isFinite(columnsPerRow) || columnsPerRow < 1) {
        return 1;
    }
    return Math.floor(columnsPerRow);
}

/**
 * Normalizes a numeric value to a finite non-negative integer, falling back when invalid.
 * @param {unknown} value Raw numeric value.
 * @param {number} fallback Default value when `value` is not finite or negative.
 * @returns {number}
 */
function normalizeNonNegativeInteger(value, fallback) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        return fallback;
    }
    return Math.floor(value);
}

/**
 * Normalizes any raw view mode value into `"grid"` or `"list"`.
 * @param {unknown} viewMode Raw view mode string.
 * @returns {VirtualizerViewMode}
 */
function normalizeViewMode(viewMode) {
    return viewMode === "grid" ? "grid" : "list";
}

/**
 * Reads a finite non-negative vertical scroll offset from `scrollContainer`.
 * @param {HTMLElement | null | undefined} scrollContainer Target scroll container.
 * @returns {number}
 */
function readScrollTop(scrollContainer) {
    const rawScrollTop = scrollContainer?.scrollTop;
    return typeof rawScrollTop === "number" && Number.isFinite(rawScrollTop) && rawScrollTop > 0
        ? rawScrollTop
        : 0;
}

/**
 * Resolves the fixed row stride in pixels for `viewMode`.
 * @param {VirtualizerViewMode} viewMode Normalized pane view mode.
 * @returns {number}
 */
function resolveRowHeightPx(viewMode) {
    return viewMode === "grid" ? GRID_ROW_HEIGHT_PX : LIST_ROW_HEIGHT_PX;
}

/**
 * Resolves the vertical top padding or sticky header offset in pixels for `viewMode`.
 * @param {VirtualizerViewMode} viewMode Normalized pane view mode.
 * @returns {number}
 */
function resolveTopOffsetPx(viewMode) {
    return viewMode === "grid" ? GRID_TOP_OFFSET_PX : LIST_HEADER_HEIGHT_PX;
}
