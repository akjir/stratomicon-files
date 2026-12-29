// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
    computeGridColumnCount,
    computeGridVerticalDelta,
    computePageStepCount,
    computeRowScrollTarget,
    computeVirtualWindow,
    createPaneVirtualizer,
    GRID_COL_GAP_PX,
    GRID_MIN_COL_WIDTH_PX,
    GRID_PADDING_X_PX,
    GRID_PADDING_Y_PX,
    GRID_ROW_HEIGHT_PX,
    LIST_HEADER_HEIGHT_PX,
    LIST_ROW_HEIGHT_PX,
    measureContainerDimensions,
    VIRTUALIZE_OVERSCAN_ROWS,
    VIRTUALIZE_THRESHOLD,
} from "../ui/domain/file_browser_virtualizer.js";
import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function createMockScrollContainer({ clientHeight = 310, clientWidth = 600, rect = null, scrollTop = 0 } = {}) {
    const documentObject = new MockDocument();
    const element = documentObject.createElement("div");
    element.clientHeight = clientHeight;
    element.clientWidth = clientWidth;
    element.scrollTop = scrollTop;
    if (rect) {
        element.setBoundingRect(rect);
    } else {
        element.setBoundingRect({
            bottom: clientHeight,
            height: clientHeight,
            left: 0,
            right: clientWidth,
            top: 0,
            width: clientWidth,
        });
    }
    return element;
}

function createFakeAnimationFrameHost() {
    let nextFrameId = 1;
    const pendingCallbacks = new Map();
    const cancelledFrameIds = [];
    const observedElements = [];
    const resizeCallbacks = [];
    let resizeDisconnectCount = 0;

    class FakeResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.disconnected = false;
            resizeCallbacks.push(this);
        }

        disconnect() {
            this.disconnected = true;
            resizeDisconnectCount += 1;
        }

        observe(target) {
            observedElements.push(target);
        }
    }

    const globalObject = {
        ResizeObserver: FakeResizeObserver,
        cancelAnimationFrame(frameId) {
            cancelledFrameIds.push(frameId);
            pendingCallbacks.delete(frameId);
        },
        requestAnimationFrame(callback) {
            const frameId = nextFrameId;
            nextFrameId += 1;
            pendingCallbacks.set(frameId, callback);
            return frameId;
        },
    };

    return {
        cancelledFrameIds,
        flushFrames() {
            const entries = [...pendingCallbacks.entries()];
            pendingCallbacks.clear();
            for (const [, callback] of entries) {
                callback(16);
            }
            return entries.length;
        },
        getPendingCount() {
            return pendingCallbacks.size;
        },
        getResizeDisconnectCount() {
            return resizeDisconnectCount;
        },
        globalObject,
        observedElements,
        triggerResize() {
            for (const observer of resizeCallbacks) {
                if (!observer.disconnected) {
                    observer.callback([]);
                }
            }
        },
    };
}

test("virtualizer exports exact geometry and threshold constants", () => {
    assert.equal(GRID_COL_GAP_PX, 14);
    assert.equal(GRID_MIN_COL_WIDTH_PX, 144);
    assert.equal(GRID_PADDING_X_PX, 40);
    assert.equal(GRID_PADDING_Y_PX, 36);
    assert.equal(GRID_ROW_HEIGHT_PX, 192);
    assert.equal(LIST_HEADER_HEIGHT_PX, 32);
    assert.equal(LIST_ROW_HEIGHT_PX, 31);
    assert.equal(VIRTUALIZE_OVERSCAN_ROWS, 6);
    assert.equal(VIRTUALIZE_THRESHOLD, 200);
});

test("computeGridColumnCount matches CSS Grid auto-fill breakpoints and handles invalid widths", () => {
    assert.equal(computeGridColumnCount(184), 1, "1 column fits at 40 + 144 = 184px");
    assert.equal(computeGridColumnCount(341), 1, "just below 2-column breakpoint stays at 1");
    assert.equal(computeGridColumnCount(342), 2, "2 columns fit at 40 + 2*144 + 14 = 342px");
    assert.equal(computeGridColumnCount(499), 2, "just below 3-column breakpoint stays at 2");
    assert.equal(computeGridColumnCount(500), 3, "3 columns fit at 40 + 3*144 + 2*14 = 500px");
    assert.equal(computeGridColumnCount(658), 4, "4 columns fit at 40 + 4*144 + 3*14 = 658px");
    assert.equal(computeGridColumnCount(1000), 6, "6 columns fit at 1000px");

    assert.equal(computeGridColumnCount(10), 1, "narrow width below padding clamps to 1");
    assert.equal(computeGridColumnCount(0), 1, "zero width clamps to 1");
    assert.equal(computeGridColumnCount(-400), 1, "negative width clamps to 1");
    assert.equal(computeGridColumnCount(Number.NaN), 1, "NaN width clamps to 1");
    assert.equal(computeGridColumnCount(Number.POSITIVE_INFINITY), 1, "Infinity width clamps to 1");
    assert.equal(computeGridColumnCount(Number.NEGATIVE_INFINITY), 1, "-Infinity width clamps to 1");
    assert.equal(computeGridColumnCount(/** @type {any} */ (undefined)), 1, "undefined width clamps to 1");
    assert.equal(computeGridColumnCount(/** @type {any} */ ("600")), 1, "non-number width clamps to 1");
});

test("measureContainerDimensions prefers positive client dimensions and falls back cleanly to bounding rect", () => {
    let rectCalls = 0;
    const readRect = (element) => {
        rectCalls += 1;
        return STRATOMICON_UI.dom.readBoundingRect(element);
    };

    const fullElement = createMockScrollContainer({
        clientHeight: 420,
        clientWidth: 720,
        rect: { bottom: 50, height: 50, left: 0, right: 100, top: 0, width: 100 },
    });
    assert.deepEqual(measureContainerDimensions(fullElement, readRect), { height: 420, width: 720 });
    assert.equal(rectCalls, 0, "does not read bounding rect when both client dimensions are positive");

    const documentObject = new MockDocument();
    const mockDefaultElement = documentObject.createElement("div");
    mockDefaultElement.setBoundingRect({ bottom: 40, height: 40, left: 0, right: 520, top: 0, width: 520 });
    assert.deepEqual(measureContainerDimensions(mockDefaultElement, readRect), { height: 400, width: 520 });
    assert.equal(rectCalls, 1, "falls back to bounding rect for missing clientWidth");

    const zeroClientElement = createMockScrollContainer({
        clientHeight: 0,
        clientWidth: 0,
        rect: { bottom: 350, height: 350, left: 0, right: 640, top: 0, width: 640 },
    });
    assert.deepEqual(measureContainerDimensions(zeroClientElement, readRect), { height: 350, width: 640 });

    const brokenElement = /** @type {any} */ ({
        clientHeight: Number.NaN,
        clientWidth: -12,
    });
    assert.deepEqual(
        measureContainerDimensions(brokenElement, () => ({
            bottom: 0,
            height: Number.NaN,
            left: 0,
            right: 0,
            top: 0,
            width: Number.POSITIVE_INFINITY,
        })),
        { height: 0, width: 0 }
    );
    assert.deepEqual(measureContainerDimensions(null, readRect), { height: 0, width: 0 });
    assert.deepEqual(measureContainerDimensions(brokenElement, null), { height: 0, width: 0 });
});

test("computeGridVerticalDelta moves by grid rows and integrates safely with stratomicon-ui moveCursor", () => {
    assert.equal(computeGridVerticalDelta(0, 0, 4, 1), 0, "empty list returns 0");
    assert.equal(computeGridVerticalDelta(0, -5, 4, -1), 0, "negative count returns 0");
    assert.equal(computeGridVerticalDelta(0, Number.NaN, 4, 1), 0, "NaN count returns 0");
    assert.equal(computeGridVerticalDelta(3, 10, 4, 0), 0, "zero direction returns 0");
    assert.equal(computeGridVerticalDelta(3, 10, 4, Number.NaN), 0, "NaN direction returns 0");
    assert.equal(computeGridVerticalDelta(-1, 10, 4, 1), 1, "no cursor moving down returns +1");
    assert.equal(computeGridVerticalDelta(-1, 10, 4, -1), -1, "no cursor moving up returns -1");
    assert.equal(computeGridVerticalDelta(2, 10, 4, 1), 4);
    assert.equal(computeGridVerticalDelta(6, 10, 4, -1), -4);
    assert.equal(computeGridVerticalDelta(2, 10, 3.9, 1), 3, "floors fractional columns");
    assert.equal(computeGridVerticalDelta(2, 10, 0, -1), -1, "clamps invalid columns to 1");
    assert.equal(computeGridVerticalDelta(2, 10, Number.NaN, 1), 1, "clamps NaN columns to 1");
    assert.equal(computeGridVerticalDelta(2, 10, Number.POSITIVE_INFINITY, 1), 1, "clamps Infinity columns to 1");

    const visibleIds = Array.from({ length: 10 }, (_, index) => `item-${index}`);
    const selectionState = STRATOMICON_UI.selection.createSelectionState();

    // Unselected cursor moving down selects first item; moving up selects last item.
    STRATOMICON_UI.selection.moveCursor(selectionState, visibleIds, computeGridVerticalDelta(-1, 10, 4, 1));
    assert.equal(selectionState.cursorId, "item-0");

    // Moving down from row 0 col 0 jumps by 4 to row 1 col 0.
    STRATOMICON_UI.selection.moveCursor(selectionState, visibleIds, computeGridVerticalDelta(0, 10, 4, 1));
    assert.equal(selectionState.cursorId, "item-4");

    // Moving down from row 1 col 2 (index 6) onto ragged last row (8, 9) clamps in bounds to item-9.
    STRATOMICON_UI.selection.selectSingle(selectionState, "item-6");
    STRATOMICON_UI.selection.moveCursor(selectionState, visibleIds, computeGridVerticalDelta(6, 10, 4, 1));
    assert.equal(selectionState.cursorId, "item-9");

    // Moving down from last row stays clamped at item-9.
    STRATOMICON_UI.selection.moveCursor(selectionState, visibleIds, computeGridVerticalDelta(9, 10, 4, 1));
    assert.equal(selectionState.cursorId, "item-9");

    // Moving up from row 0 col 2 clamps in bounds to item-0.
    STRATOMICON_UI.selection.selectSingle(selectionState, "item-2");
    STRATOMICON_UI.selection.moveCursor(selectionState, visibleIds, computeGridVerticalDelta(2, 10, 4, -1));
    assert.equal(selectionState.cursorId, "item-0");
});

test("computePageStepCount calculates viewport-scaled steps for list, grid, legacy fallback, and headless fallbacks", () => {
    assert.equal(computePageStepCount({ columnsPerRow: 4, viewMode: "list", viewportHeight: 0 }), 10);
    assert.equal(computePageStepCount({ columnsPerRow: 4, viewMode: "list", viewportHeight: -100 }), 10);
    assert.equal(computePageStepCount({ columnsPerRow: 4, viewMode: "grid", viewportHeight: Number.NaN }), 10);
    assert.equal(
        computePageStepCount({ columnsPerRow: 4, viewMode: /** @type {any} */ ("columns"), viewportHeight: Number.POSITIVE_INFINITY }),
        10
    );

    assert.equal(computePageStepCount({ columnsPerRow: 1, viewMode: "list", viewportHeight: 342 }), 10);
    assert.equal(computePageStepCount({ columnsPerRow: 1, viewMode: "list", viewportHeight: 20 }), 1);
    assert.equal(computePageStepCount({ columnsPerRow: 1, viewMode: "list", viewportHeight: 94 }), 2);

    // Legacy "columns" falls back to list geometry.
    assert.equal(
        computePageStepCount({ columnsPerRow: 1, viewMode: /** @type {any} */ ("columns"), viewportHeight: 342 }),
        10
    );

    assert.equal(computePageStepCount({ columnsPerRow: 4, viewMode: "grid", viewportHeight: 400 }), 8);
    assert.equal(computePageStepCount({ columnsPerRow: 5, viewMode: "grid", viewportHeight: 100 }), 5);
    assert.equal(computePageStepCount({ columnsPerRow: 0, viewMode: "grid", viewportHeight: 600 }), 3);
    assert.equal(
        computePageStepCount({ columnsPerRow: Number.POSITIVE_INFINITY, viewMode: "grid", viewportHeight: 400 }),
        2
    );
});

test("computeVirtualWindow handles empty lists, 10,000-item list views, legacy fallback, and extreme scroll inputs", () => {
    const emptyList = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 6,
        scrollTop: 5000,
        totalCount: 0,
        viewMode: "list",
        viewportHeight: 400,
    });
    assert.deepEqual(emptyList, {
        bottomSpacerPx: 0,
        columnsPerRow: 1,
        endIndex: 0,
        rowHeightPx: LIST_ROW_HEIGHT_PX,
        startIndex: 0,
        topSpacerPx: 0,
        totalRows: 0,
    });

    const listTop = computeVirtualWindow({
        columnsPerRow: 4,
        overscanRows: 6,
        scrollTop: 0,
        totalCount: 10000,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.deepEqual(listTop, {
        bottomSpacerPx: (10000 - 16) * LIST_ROW_HEIGHT_PX,
        columnsPerRow: 1,
        endIndex: 16,
        rowHeightPx: LIST_ROW_HEIGHT_PX,
        startIndex: 0,
        topSpacerPx: 0,
        totalRows: 10000,
    });

    const listMid = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 6,
        scrollTop: LIST_HEADER_HEIGHT_PX + 5000 * LIST_ROW_HEIGHT_PX,
        totalCount: 10000,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(listMid.startIndex, 4994);
    assert.equal(listMid.endIndex, 5016);
    assert.equal(listMid.topSpacerPx, 4994 * LIST_ROW_HEIGHT_PX);
    assert.equal(listMid.bottomSpacerPx, (10000 - 5016) * LIST_ROW_HEIGHT_PX);
    assert.equal(
        listMid.topSpacerPx + (listMid.endIndex - listMid.startIndex) * listMid.rowHeightPx + listMid.bottomSpacerPx,
        listMid.totalRows * listMid.rowHeightPx,
        "spacer heights plus rendered rows match total content height"
    );

    const legacyColumnsFallback = computeVirtualWindow({
        columnsPerRow: 3,
        overscanRows: 0,
        scrollTop: LIST_HEADER_HEIGHT_PX + 100 * LIST_ROW_HEIGHT_PX,
        totalCount: 10000,
        viewMode: /** @type {any} */ ("columns"),
        viewportHeight: 310,
    });
    assert.deepEqual(legacyColumnsFallback, {
        bottomSpacerPx: (10000 - 110) * LIST_ROW_HEIGHT_PX,
        columnsPerRow: 1,
        endIndex: 110,
        rowHeightPx: LIST_ROW_HEIGHT_PX,
        startIndex: 100,
        topSpacerPx: 100 * LIST_ROW_HEIGHT_PX,
        totalRows: 10000,
    });

    const unmeasuredList = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: Number.NaN,
        scrollTop: Number.NaN,
        totalCount: 500,
        viewMode: "list",
        viewportHeight: 0,
    });
    assert.equal(unmeasuredList.startIndex, 0);
    assert.equal(unmeasuredList.endIndex, 22, "unmeasured viewport falls back to 16 visible rows + 6 overscan");
    assert.equal(unmeasuredList.topSpacerPx, 0);

    const overscrolled = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 4,
        scrollTop: 999999,
        totalCount: 50,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.ok(overscrolled.startIndex >= 0 && overscrolled.startIndex < overscrolled.endIndex);
    assert.equal(overscrolled.endIndex, 50);
    assert.equal(overscrolled.bottomSpacerPx, 0);
    assert.equal(
        overscrolled.topSpacerPx + (overscrolled.endIndex - overscrolled.startIndex) * LIST_ROW_HEIGHT_PX,
        50 * LIST_ROW_HEIGHT_PX
    );
});

test("computeVirtualWindow maintains whole-row alignment in Grid view including ragged trailing rows", () => {
    const columnsPerRow = 5;
    const totalCount = 10003;
    const midGrid = computeVirtualWindow({
        columnsPerRow,
        overscanRows: 2,
        scrollTop: 18 + 100 * GRID_ROW_HEIGHT_PX,
        totalCount,
        viewMode: "grid",
        viewportHeight: 576,
    });

    assert.equal(midGrid.columnsPerRow, 5);
    assert.equal(midGrid.rowHeightPx, GRID_ROW_HEIGHT_PX);
    assert.equal(midGrid.totalRows, 2001);
    assert.equal(midGrid.startIndex, 98 * 5);
    assert.equal(midGrid.endIndex, 105 * 5);
    assert.equal(midGrid.startIndex % columnsPerRow, 0, "grid startIndex aligns to row boundary");
    assert.equal(midGrid.endIndex % columnsPerRow, 0, "grid interior endIndex aligns to row boundary");
    assert.equal(midGrid.topSpacerPx, 98 * GRID_ROW_HEIGHT_PX);
    assert.equal(midGrid.bottomSpacerPx, (2001 - 105) * GRID_ROW_HEIGHT_PX);

    const endGrid = computeVirtualWindow({
        columnsPerRow,
        overscanRows: 2,
        scrollTop: 18 + 1998 * GRID_ROW_HEIGHT_PX,
        totalCount,
        viewMode: "grid",
        viewportHeight: 576,
    });
    assert.equal(endGrid.startIndex, 1996 * 5);
    assert.equal(endGrid.startIndex % columnsPerRow, 0);
    assert.equal(endGrid.endIndex, 10003, "ragged final row clamps cleanly to totalCount");
    assert.equal(endGrid.bottomSpacerPx, 0);
});

test("computeRowScrollTarget computes up, down, already-visible, unmeasured, and grid targets", () => {
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: -1,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 300,
        }),
        null
    );
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: Number.NaN,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 300,
        }),
        null
    );

    // Already visible in list mode.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 2,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 310,
        }),
        null
    );

    // Above viewport in list mode -> scrolls up so itemTop sits right below the sticky header.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 2,
            scrollTop: 500,
            viewMode: "list",
            viewportHeight: 310,
        }),
        2 * LIST_ROW_HEIGHT_PX
    );

    // Below viewport in list mode -> scrolls down to itemBottom - viewportHeight.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 20,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 310,
        }),
        LIST_HEADER_HEIGHT_PX + 21 * LIST_ROW_HEIGHT_PX - 310
    );

    // Unmeasured viewport returns itemTop adjusted for list sticky header.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 5,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 0,
        }),
        5 * LIST_ROW_HEIGHT_PX
    );

    // Grid mode row lookup (index 11 with 4 columns -> row 2).
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 4,
            index: 11,
            scrollTop: 0,
            viewMode: "grid",
            viewportHeight: 400,
        }),
        18 + 3 * GRID_ROW_HEIGHT_PX - 400
    );
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 4,
            index: 11,
            scrollTop: 18 + 2 * GRID_ROW_HEIGHT_PX,
            viewMode: "grid",
            viewportHeight: 400,
        }),
        null
    );
});

test("createPaneVirtualizer skips scroll and ResizeObserver hooks at or below threshold", () => {
    const scrollContainer = createMockScrollContainer({ clientHeight: 310, clientWidth: 600 });
    const frameHost = createFakeAnimationFrameHost();
    const renderedWindows = [];

    const virtualizer = createPaneVirtualizer({
        globalObject: frameHost.globalObject,
        onRenderWindow(windowState) {
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer,
        totalCount: VIRTUALIZE_THRESHOLD,
        viewMode: "list",
    });

    assert.equal(virtualizer.isVirtualized(), false);
    assert.equal(scrollContainer.listeners.get("scroll")?.size ?? 0, 0, "no scroll listener below threshold");
    assert.equal(frameHost.observedElements.length, 0, "no ResizeObserver attached below threshold");
    assert.deepEqual(virtualizer.getRenderedRange(), { endIndex: 0, startIndex: 0 });

    assert.equal(virtualizer.updateWindow(false), true);
    assert.equal(renderedWindows.length, 1);
    assert.deepEqual(renderedWindows[0], {
        bottomSpacerPx: 0,
        columnsPerRow: 1,
        endIndex: VIRTUALIZE_THRESHOLD,
        rowHeightPx: LIST_ROW_HEIGHT_PX,
        startIndex: 0,
        topSpacerPx: 0,
        totalRows: VIRTUALIZE_THRESHOLD,
    });
    assert.deepEqual(virtualizer.getRenderedRange(), { endIndex: VIRTUALIZE_THRESHOLD, startIndex: 0 });

    assert.equal(virtualizer.updateWindow(false), false, "unchanged window does not re-render");
    assert.equal(virtualizer.updateWindow(true), true, "forced update always re-renders");
    assert.equal(renderedWindows.length, 2);

    virtualizer.dispose();
    virtualizer.dispose();
    assert.equal(virtualizer.updateWindow(true), false, "disposed virtualizer ignores updates");
});

test("createPaneVirtualizer supports deterministic synchronous scroll in Mock DOM without rAF", () => {
    const scrollContainer = createMockScrollContainer({ clientHeight: 310, clientWidth: 600 });
    const renderedWindows = [];

    const virtualizer = createPaneVirtualizer({
        onRenderWindow(windowState) {
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer,
        totalCount: 1000,
        viewMode: "list",
    });

    assert.equal(virtualizer.isVirtualized(), true);
    assert.equal(scrollContainer.listeners.get("scroll")?.size, 1);
    assert.equal(virtualizer.getColumnsPerRow(), 1);
    assert.equal(virtualizer.getPageStepCount(), 8);

    virtualizer.updateWindow(true);
    assert.equal(renderedWindows.length, 1);
    assert.equal(renderedWindows[0].startIndex, 0);

    // Small scroll that keeps the same window does not re-render.
    scrollContainer.scrollTop = 10;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(renderedWindows.length, 1);

    // Large scroll moves the window synchronously.
    scrollContainer.scrollTop = LIST_HEADER_HEIGHT_PX + 200 * LIST_ROW_HEIGHT_PX;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(renderedWindows.length, 2);
    assert.equal(renderedWindows[1].startIndex, 194);
    assert.deepEqual(virtualizer.getRenderedRange(), {
        endIndex: renderedWindows[1].endIndex,
        startIndex: 194,
    });

    // ensureIndexVisible scrolls up, down, and skips already-visible indices.
    assert.equal(virtualizer.ensureIndexVisible(-1), false);
    assert.equal(virtualizer.ensureIndexVisible(1000), false);
    assert.equal(virtualizer.ensureIndexVisible(202), false, "already visible index returns false");

    assert.equal(virtualizer.ensureIndexVisible(500), true, "scrolls down to index 500");
    assert.equal(scrollContainer.scrollTop, LIST_HEADER_HEIGHT_PX + 501 * LIST_ROW_HEIGHT_PX - 310);
    assert.ok(virtualizer.getRenderedRange().startIndex <= 500 && virtualizer.getRenderedRange().endIndex > 500);

    assert.equal(virtualizer.ensureIndexVisible(5), true, "scrolls up to index 5 below sticky header");
    assert.equal(scrollContainer.scrollTop, 5 * LIST_ROW_HEIGHT_PX);
    assert.ok(virtualizer.getRenderedRange().startIndex <= 5 && virtualizer.getRenderedRange().endIndex > 5);

    virtualizer.dispose();
    assert.equal(scrollContainer.listeners.get("scroll")?.size ?? 0, 0, "scroll listener removed on dispose");
    assert.equal(virtualizer.ensureIndexVisible(400), false);
});

test("createPaneVirtualizer throttles scroll via rAF, reacts to ResizeObserver, and cleans up idempotently", () => {
    const scrollContainer = createMockScrollContainer({ clientHeight: 400, clientWidth: 500 });
    const frameHost = createFakeAnimationFrameHost();
    const renderedWindows = [];

    const virtualizer = createPaneVirtualizer({
        globalObject: frameHost.globalObject,
        onRenderWindow(windowState) {
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer,
        totalCount: 600,
        viewMode: "grid",
    });

    assert.equal(virtualizer.isVirtualized(), true);
    assert.equal(virtualizer.getColumnsPerRow(), 3);
    assert.equal(virtualizer.getPageStepCount(), 6);
    assert.deepEqual(frameHost.observedElements, [scrollContainer]);

    virtualizer.updateWindow(true);
    assert.equal(renderedWindows.length, 1);
    assert.equal(renderedWindows[0].columnsPerRow, 3);

    // Burst of scroll events coalesces into one rAF call.
    scrollContainer.scrollTop = 400;
    scrollContainer.dispatchEvent({ type: "scroll" });
    scrollContainer.scrollTop = 1200;
    scrollContainer.dispatchEvent({ type: "scroll" });
    scrollContainer.scrollTop = 2400;
    scrollContainer.dispatchEvent({ type: "scroll" });

    assert.equal(frameHost.getPendingCount(), 1, "burst scroll events queue a single rAF");
    assert.equal(renderedWindows.length, 1, "does not render before rAF flushes");

    frameHost.flushFrames();
    assert.equal(renderedWindows.length, 2);
    assert.equal(renderedWindows[1].startIndex % 3, 0);

    // Container resize recalculates grid columns via ResizeObserver + rAF.
    scrollContainer.clientWidth = 820;
    frameHost.triggerResize();
    assert.equal(frameHost.getPendingCount(), 1);
    frameHost.flushFrames();
    assert.equal(renderedWindows.length, 3);
    assert.equal(renderedWindows[2].columnsPerRow, 5);
    assert.equal(virtualizer.getColumnsPerRow(), 5);
    assert.equal(virtualizer.getPageStepCount(), 10);

    // Queue another scroll frame and dispose before it flushes.
    scrollContainer.scrollTop = 3600;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(frameHost.getPendingCount(), 1);

    virtualizer.dispose();
    assert.equal(frameHost.cancelledFrameIds.length, 1, "pending rAF cancelled on dispose");
    assert.equal(frameHost.getResizeDisconnectCount(), 1, "ResizeObserver disconnected on dispose");
    assert.equal(scrollContainer.listeners.get("scroll")?.size ?? 0, 0);

    // Repeated dispose is idempotent.
    virtualizer.dispose();
    assert.equal(frameHost.cancelledFrameIds.length, 1);
    assert.equal(frameHost.getResizeDisconnectCount(), 1);

    // Post-dispose resize and scroll events do not trigger renders.
    scrollContainer.scrollTop = 0;
    scrollContainer.dispatchEvent({ type: "scroll" });
    frameHost.triggerResize();
    frameHost.flushFrames();
    assert.equal(renderedWindows.length, 3);
});

test("createPaneVirtualizer binds passive scroll listeners, handles rAF id 0, this-binding, and re-entrant frames", () => {
    const scrollContainer = createMockScrollContainer({ clientHeight: 320, clientWidth: 658 });
    const listenerRegistrations = [];
    const originalAddEventListener = scrollContainer.addEventListener.bind(scrollContainer);
    scrollContainer.addEventListener = (eventName, handler, listenerOptions) => {
        listenerRegistrations.push({ eventName, listenerOptions });
        return originalAddEventListener(eventName, handler, listenerOptions);
    };

    const cancelledIds = [];
    const pendingCallbacks = new Map();
    let nextId = 0;
    const strictGlobal = {
        cancelAnimationFrame(frameId) {
            assert.equal(this, strictGlobal, "cancelAnimationFrame receives globalObject as this");
            cancelledIds.push(frameId);
            pendingCallbacks.delete(frameId);
        },
        requestAnimationFrame(callback) {
            assert.equal(this, strictGlobal, "requestAnimationFrame receives globalObject as this");
            const frameId = nextId;
            nextId += 1;
            pendingCallbacks.set(frameId, callback);
            return frameId;
        },
    };

    const rendered = [];
    const virtualizer = createPaneVirtualizer({
        globalObject: strictGlobal,
        onRenderWindow(windowState) {
            rendered.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer,
        totalCount: 1000,
        viewMode: "grid",
    });

    assert.equal(listenerRegistrations.length, 1);
    assert.equal(listenerRegistrations[0].eventName, "scroll");
    assert.equal(listenerRegistrations[0].listenerOptions?.passive, true, "scroll listener is passive");
    assert.ok(listenerRegistrations[0].listenerOptions?.signal instanceof AbortSignal);

    virtualizer.updateWindow(true);
    assert.equal(rendered.length, 1);

    // First frame returns id 0; second scroll event must coalesce instead of double-scheduling.
    scrollContainer.scrollTop = 600;
    scrollContainer.dispatchEvent({ type: "scroll" });
    scrollContainer.scrollTop = 1200;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(pendingCallbacks.size, 1, "frame id 0 coalesces subsequent scroll events");
    assert.ok(pendingCallbacks.has(0));

    // Dispose must cancel frame id 0.
    virtualizer.dispose();
    assert.deepEqual(cancelledIds, [0], "dispose cancels pending frame id 0");

    // Re-entrant synchronous requestAnimationFrame mock must not jam subsequent scroll updates.
    const syncScrollContainer = createMockScrollContainer({ clientHeight: 320, clientWidth: 400 });
    const syncRendered = [];
    const syncVirtualizer = createPaneVirtualizer({
        globalObject: {
            requestAnimationFrame(callback) {
                callback(0);
                return 7;
            },
        },
        onRenderWindow(windowState) {
            syncRendered.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: syncScrollContainer,
        totalCount: 500,
        viewMode: "list",
    });

    syncVirtualizer.updateWindow(true);
    syncScrollContainer.scrollTop = LIST_HEADER_HEIGHT_PX + 20 * LIST_ROW_HEIGHT_PX;
    syncScrollContainer.dispatchEvent({ type: "scroll" });
    syncScrollContainer.scrollTop = LIST_HEADER_HEIGHT_PX + 50 * LIST_ROW_HEIGHT_PX;
    syncScrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(syncRendered.length, 3, "re-entrant rAF allows subsequent scroll updates");
    assert.equal(syncVirtualizer.ensureIndexVisible(120), true, "scrolls list view to index 120");
    assert.equal(syncScrollContainer.scrollTop, LIST_HEADER_HEIGHT_PX + 121 * LIST_ROW_HEIGHT_PX - 320);
    syncVirtualizer.dispose();
});

test("createPaneVirtualizer handles zero entries and grid ensureIndexVisible cleanly", () => {
    const emptyContainer = createMockScrollContainer({ clientHeight: 300, clientWidth: 600 });
    const emptyWindows = [];
    const emptyVirtualizer = createPaneVirtualizer({
        onRenderWindow(windowState) {
            emptyWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: emptyContainer,
        totalCount: 0,
        viewMode: "list",
    });

    assert.equal(emptyVirtualizer.isVirtualized(), false);
    assert.equal(emptyVirtualizer.updateWindow(false), true);
    assert.deepEqual(emptyWindows[0], {
        bottomSpacerPx: 0,
        columnsPerRow: 1,
        endIndex: 0,
        rowHeightPx: LIST_ROW_HEIGHT_PX,
        startIndex: 0,
        topSpacerPx: 0,
        totalRows: 0,
    });
    assert.equal(emptyVirtualizer.ensureIndexVisible(0), false);
    emptyVirtualizer.dispose();

    const gridContainer = createMockScrollContainer({ clientHeight: 400, clientWidth: 658 });
    const gridWindows = [];
    const gridVirtualizer = createPaneVirtualizer({
        onRenderWindow(windowState) {
            gridWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: gridContainer,
        totalCount: 1000,
        viewMode: "grid",
    });

    assert.equal(gridVirtualizer.getColumnsPerRow(), 4);
    assert.equal(gridVirtualizer.ensureIndexVisible(0), true, "re-windows when index is visible but unrendered");
    assert.equal(gridWindows.length, 1);
    assert.equal(gridVirtualizer.ensureIndexVisible(0), false, "already visible and rendered returns false");
    assert.equal(gridVirtualizer.ensureIndexVisible(200), true, "scrolls down to row 50 in 4-column grid");
    assert.equal(gridContainer.scrollTop, 18 + 51 * GRID_ROW_HEIGHT_PX - 400);
    gridVirtualizer.dispose();
});

test("computeRowScrollTarget prevents List sticky-header occlusion including row 0 and tiny viewports", () => {
    // Unmeasured viewport scrolls row 0 to 0 instead of 32px, and row 4 to 4 * rowHeight.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 0,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 0,
        }),
        0,
        "unmeasured List viewport must scroll row 0 to 0"
    );
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 4,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: Number.NaN,
        }),
        4 * LIST_ROW_HEIGHT_PX,
        "unmeasured List viewport must subtract sticky header height"
    );

    // Row 0 partially hidden behind the 32px sticky header scrolls back to 0.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 0,
            scrollTop: 10,
            viewMode: "list",
            viewportHeight: 310,
        }),
        0,
        "row 0 behind sticky header must scroll to 0"
    );

    // Row 5 occluded behind sticky header (itemTop=187 < scrollTop+32=197) scrolls up to itemTop - 32 = 155.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 5,
            scrollTop: 5 * LIST_ROW_HEIGHT_PX + 10,
            viewMode: "list",
            viewportHeight: 310,
        }),
        5 * LIST_ROW_HEIGHT_PX,
        "row occluded behind 32px sticky header must scroll up to itemTop - 32"
    );

    // Row 5 aligned immediately below sticky header is already visible.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 5,
            scrollTop: 5 * LIST_ROW_HEIGHT_PX,
            viewMode: "list",
            viewportHeight: 310,
        }),
        null,
        "row flush below sticky header must return null"
    );

    // Tiny viewport (40px < 32px header + 31px row) must never push row top behind sticky header.
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 5,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 40,
        }),
        5 * LIST_ROW_HEIGHT_PX,
        "tiny List viewport must clamp bottom-scroll target so row top clears sticky header"
    );
    assert.equal(
        computeRowScrollTarget({
            columnsPerRow: 1,
            index: 0,
            scrollTop: 0,
            viewMode: "list",
            viewportHeight: 40,
        }),
        0,
        "tiny List viewport for row 0 must clamp to 0"
    );
});

test("computeVirtualWindow clamps overscrolled shrink to full bottom visible window", () => {
    const shrunkList = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: VIRTUALIZE_OVERSCAN_ROWS,
        scrollTop: 20000,
        totalCount: 250,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(shrunkList.totalRows, 250);
    assert.equal(shrunkList.startIndex, 234, "firstVisibleRow clamps to 240 minus 6 overscan rows");
    assert.equal(shrunkList.endIndex, 250, "endIndex covers final row");
    assert.equal(shrunkList.endIndex - shrunkList.startIndex, 16, "mounts full 10 visible rows + 6 overscan");
    assert.equal(shrunkList.topSpacerPx, 234 * LIST_ROW_HEIGHT_PX);
    assert.equal(shrunkList.bottomSpacerPx, 0);

    const shrunkGrid = computeVirtualWindow({
        columnsPerRow: 5,
        overscanRows: 2,
        scrollTop: 50000,
        totalCount: 250,
        viewMode: "grid",
        viewportHeight: 576,
    });
    assert.equal(shrunkGrid.totalRows, 50);
    assert.equal(shrunkGrid.startIndex, 45 * 5, "grid firstVisibleRow clamps to 47 minus 2 overscan rows");
    assert.equal(shrunkGrid.endIndex, 250);
    assert.equal(shrunkGrid.bottomSpacerPx, 0);

    const shortList = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 6,
        scrollTop: 9000,
        totalCount: 4,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(shortList.startIndex, 0, "short list smaller than viewport clamps firstVisibleRow to 0");
    assert.equal(shortList.endIndex, 4);
    assert.equal(shortList.topSpacerPx, 0);
    assert.equal(shortList.bottomSpacerPx, 0);
});

test("createPaneVirtualizer ensureIndexVisible batches a single layout read before writing scrollTop", () => {
    const scrollContainer = createMockScrollContainer({
        clientHeight: 0,
        clientWidth: 0,
        rect: { bottom: 310, height: 310, left: 0, right: 600, top: 0, width: 600 },
    });
    const events = [];
    const originalGetBoundingClientRect = scrollContainer.getBoundingClientRect.bind(scrollContainer);
    scrollContainer.getBoundingClientRect = () => {
        events.push("readRect");
        return originalGetBoundingClientRect();
    };
    let backedScrollTop = 0;
    Object.defineProperty(scrollContainer, "scrollTop", {
        configurable: true,
        get() {
            return backedScrollTop;
        },
        set(nextValue) {
            events.push("writeScrollTop");
            backedScrollTop = nextValue;
        },
    });

    const renderedWindows = [];
    const virtualizer = createPaneVirtualizer({
        onRenderWindow(windowState) {
            events.push("renderWindow");
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer,
        totalCount: 1000,
        viewMode: "list",
    });

    virtualizer.updateWindow(true);
    events.length = 0;

    assert.equal(virtualizer.ensureIndexVisible(500), true);
    assert.deepEqual(
        events,
        ["readRect", "writeScrollTop", "renderWindow"],
        "ensureIndexVisible must read layout once before writing scrollTop and never re-read layout after write"
    );
    assert.equal(backedScrollTop, LIST_HEADER_HEIGHT_PX + 501 * LIST_ROW_HEIGHT_PX - 310);
    assert.ok(virtualizer.getRenderedRange().startIndex <= 500 && virtualizer.getRenderedRange().endIndex > 500);

    // Unrendered but already in-viewport index also uses only one layout read.
    const unrenderedContainer = createMockScrollContainer({
        clientHeight: 0,
        clientWidth: 0,
        rect: { bottom: 310, height: 310, left: 0, right: 600, top: 0, width: 600 },
    });
    let unrenderedRectCalls = 0;
    const originalUnrenderedRect = unrenderedContainer.getBoundingClientRect.bind(unrenderedContainer);
    unrenderedContainer.getBoundingClientRect = () => {
        unrenderedRectCalls += 1;
        return originalUnrenderedRect();
    };
    const unrenderedVirtualizer = createPaneVirtualizer({
        onRenderWindow() {},
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: unrenderedContainer,
        totalCount: 500,
        viewMode: "list",
    });
    assert.equal(unrenderedVirtualizer.ensureIndexVisible(0), true);
    assert.equal(unrenderedRectCalls, 1, "unrendered ensureIndexVisible must read bounding rect once");

    virtualizer.dispose();
    unrenderedVirtualizer.dispose();
});

test("createPaneVirtualizer supports single-pass initialScrollTop and explicit overrideScrollTop", () => {
    const listContainer = createMockScrollContainer({ clientHeight: 310, clientWidth: 220, scrollTop: 0 });
    const initialOffset = LIST_HEADER_HEIGHT_PX + 50 * LIST_ROW_HEIGHT_PX;
    const overrideOffset = LIST_HEADER_HEIGHT_PX + 100 * LIST_ROW_HEIGHT_PX;
    const preScrolledOffset = LIST_HEADER_HEIGHT_PX + 20 * LIST_ROW_HEIGHT_PX;
    const renderedWindows = [];
    const virtualizer = createPaneVirtualizer({
        initialScrollTop: initialOffset,
        onRenderWindow(windowState) {
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: listContainer,
        totalCount: 500,
        viewMode: "list",
    });

    assert.equal(virtualizer.updateWindow(true), true);
    assert.equal(renderedWindows.length, 1, "initialScrollTop must render target slice in a single pass");
    assert.equal(renderedWindows[0].startIndex, 44, "row 50 minus 6 overscan");
    assert.equal(renderedWindows[0].endIndex, 66, "row 50 + 10 visible + 6 overscan");

    // Applying matching scrollTop and firing scroll produces no redundant re-render.
    listContainer.scrollTop = initialOffset;
    listContainer.dispatchEvent({ type: "scroll" });
    assert.equal(renderedWindows.length, 1, "restoring scrollTop after initialScrollTop must not double-render");

    // Scrolling back to 0 later must NOT re-apply consumed initialScrollTop.
    listContainer.scrollTop = 0;
    listContainer.dispatchEvent({ type: "scroll" });
    assert.equal(renderedWindows.length, 2);
    assert.equal(renderedWindows[1].startIndex, 0);

    // Explicit overrideScrollTop takes precedence even when scrollContainer.scrollTop is 0.
    assert.equal(virtualizer.updateWindow(true, overrideOffset), true);
    assert.equal(renderedWindows.length, 3);
    assert.equal(renderedWindows[2].startIndex, 94, "overrideScrollTop row 100 minus 6 overscan");

    // Non-zero existing scrollContainer.scrollTop takes precedence over initialScrollTop.
    const preScrolledContainer = createMockScrollContainer({ clientHeight: 310, clientWidth: 220, scrollTop: preScrolledOffset });
    const preScrolledWindows = [];
    const preScrolledVirtualizer = createPaneVirtualizer({
        initialScrollTop: overrideOffset,
        onRenderWindow(windowState) {
            preScrolledWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: preScrolledContainer,
        totalCount: 500,
        viewMode: "list",
    });
    preScrolledVirtualizer.updateWindow(true);
    assert.equal(preScrolledWindows.length, 1);
    assert.equal(preScrolledWindows[0].startIndex, 14, "existing non-zero scrollTop row 20 minus 6 overscan");

    virtualizer.dispose();
    preScrolledVirtualizer.dispose();
});

test("computeVirtualWindow includes bottom partial row when overscanRows is 0 and scrollTop is mid-row", () => {
    // List view: viewport=310px (10 rows), safeScrollTop=15px covers [15, 325) -> rows 0..10 (11 rows).
    const listPartial = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 0,
        scrollTop: LIST_HEADER_HEIGHT_PX + 15,
        totalCount: 100,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(listPartial.startIndex, 0);
    assert.equal(listPartial.endIndex, 11, "mid-row scroll with overscan=0 must include bottom partially visible row");
    assert.equal(listPartial.bottomSpacerPx, (100 - 11) * LIST_ROW_HEIGHT_PX);

    // Mid-list fractional scroll by 1px: safeScrollTop=5*31+1=156 covers [156, 466) -> rows 5..15 (11 rows).
    const listMidPartial = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 0,
        scrollTop: LIST_HEADER_HEIGHT_PX + 5 * LIST_ROW_HEIGHT_PX + 1,
        totalCount: 100,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(listMidPartial.startIndex, 5);
    assert.equal(listMidPartial.endIndex, 16);
    assert.equal(listMidPartial.topSpacerPx, 5 * LIST_ROW_HEIGHT_PX);
    assert.equal(listMidPartial.bottomSpacerPx, (100 - 16) * LIST_ROW_HEIGHT_PX);

    // Exact row boundary remains 10 rows with overscan=0.
    const listExact = computeVirtualWindow({
        columnsPerRow: 1,
        overscanRows: 0,
        scrollTop: LIST_HEADER_HEIGHT_PX + 5 * LIST_ROW_HEIGHT_PX,
        totalCount: 100,
        viewMode: "list",
        viewportHeight: 310,
    });
    assert.equal(listExact.startIndex, 5);
    assert.equal(listExact.endIndex, 15);

    // Grid view: viewport=576px (3 rows), safeScrollTop=10px covers [10, 586) -> rows 0..3 (4 rows * 4 cols = 16).
    const gridPartial = computeVirtualWindow({
        columnsPerRow: 4,
        overscanRows: 0,
        scrollTop: 18 + 10,
        totalCount: 100,
        viewMode: "grid",
        viewportHeight: 576,
    });
    assert.equal(gridPartial.startIndex, 0);
    assert.equal(gridPartial.endIndex, 16, "grid mid-row scroll with overscan=0 must include bottom partial row");
    assert.equal(gridPartial.bottomSpacerPx, (25 - 4) * GRID_ROW_HEIGHT_PX);
});

test("createPaneVirtualizer bails out on non-forced 0x0 collapse and avoids TDZ on synchronous ResizeObserver callbacks", () => {
    // 1. Non-forced updateWindow(false) preserves existing Grid columns when container collapses to 0x0.
    const gridContainer = createMockScrollContainer({ clientHeight: 400, clientWidth: 658 });
    const frameHost = createFakeAnimationFrameHost();
    const renderedWindows = [];
    const virtualizer = createPaneVirtualizer({
        globalObject: frameHost.globalObject,
        onRenderWindow(windowState) {
            renderedWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: gridContainer,
        totalCount: 600,
        viewMode: "grid",
    });

    assert.equal(virtualizer.updateWindow(true), true);
    assert.equal(renderedWindows.length, 1);
    assert.equal(renderedWindows[0].columnsPerRow, 4);
    const previousRange = virtualizer.getRenderedRange();

    // Hide/collapse container to 0x0 and fire ResizeObserver + direct non-forced update.
    gridContainer.clientWidth = 0;
    gridContainer.clientHeight = 0;
    gridContainer.setBoundingRect({ bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 });
    frameHost.triggerResize();
    frameHost.flushFrames();
    assert.equal(virtualizer.updateWindow(false), false, "non-forced update must bail out on 0x0 collapse");
    assert.equal(renderedWindows.length, 1, "0x0 collapse must not collapse Grid columns to 1 or re-render");
    assert.deepEqual(virtualizer.getRenderedRange(), previousRange);

    // Restoring container dimensions resumes normal re-windowing.
    gridContainer.clientWidth = 820;
    gridContainer.clientHeight = 400;
    gridContainer.setBoundingRect({ bottom: 400, height: 400, left: 0, right: 820, top: 0, width: 820 });
    frameHost.triggerResize();
    frameHost.flushFrames();
    assert.equal(renderedWindows.length, 2);
    assert.equal(renderedWindows[1].columnsPerRow, 5);

    // Forced updateWindow(true) still runs even on 0x0 container.
    gridContainer.clientWidth = 0;
    gridContainer.clientHeight = 0;
    gridContainer.setBoundingRect({ bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 });
    assert.equal(virtualizer.updateWindow(true), true, "forced updateWindow(true) still runs when 0x0");
    assert.equal(renderedWindows.length, 3);
    virtualizer.dispose();

    // 2. Initial render (lastWindow === null) still runs on 0x0 container.
    const initialZeroContainer = createMockScrollContainer({
        clientHeight: 0,
        clientWidth: 0,
        rect: { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 },
    });
    const initialZeroWindows = [];
    const initialZeroVirtualizer = createPaneVirtualizer({
        onRenderWindow(windowState) {
            initialZeroWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: initialZeroContainer,
        totalCount: 500,
        viewMode: "list",
    });
    assert.equal(initialZeroVirtualizer.updateWindow(false), true, "initial render must still run when 0x0");
    assert.equal(initialZeroWindows.length, 1);
    initialZeroVirtualizer.dispose();

    // 3. Synchronous ResizeObserver callback during construction must not throw TDZ ReferenceError.
    let syncObserverDisconnected = 0;
    class SynchronousResizeObserver {
        constructor(callback) {
            this.callback = callback;
        }
        disconnect() {
            syncObserverDisconnected += 1;
        }
        observe() {
            this.callback([]);
        }
    }
    const syncContainer = createMockScrollContainer({ clientHeight: 310, clientWidth: 600 });
    const syncWindows = [];
    const syncVirtualizer = createPaneVirtualizer({
        globalObject: { ResizeObserver: SynchronousResizeObserver },
        onRenderWindow(windowState) {
            syncWindows.push(windowState);
        },
        readBoundingRect: STRATOMICON_UI.dom.readBoundingRect,
        scrollContainer: syncContainer,
        totalCount: 500,
        viewMode: "list",
    });
    assert.equal(syncWindows.length, 1, "synchronous ResizeObserver callback renders safely");
    syncVirtualizer.dispose();
    assert.equal(syncObserverDisconnected, 1, "synchronous ResizeObserver disconnects cleanly on dispose");
});

test("stratomicon-files.css grid tile height and grid row gap align with GRID_ROW_HEIGHT_PX", () => {
    const css = fs.readFileSync(new URL("../ui/stratomicon-files.css", import.meta.url), "utf8");
    const gridViewBlock = css.match(/\.sf-grid-view\s*\{[^}]*\}/);
    const gridTileBlock = css.match(/\.sf-grid-tile\s*\{[^}]*\}/);
    assert.ok(gridViewBlock, ".sf-grid-view block must exist");
    assert.ok(gridTileBlock, ".sf-grid-tile block must exist");

    const gapMatch = gridViewBlock[0].match(/gap\s*:\s*(\d+)px\s+(\d+)px/);
    const heightMatch = gridTileBlock[0].match(/height\s*:\s*(\d+)px/);
    assert.ok(gapMatch, ".sf-grid-view must declare explicit pixel row and column gap");
    assert.ok(heightMatch, ".sf-grid-tile must declare explicit fixed pixel height");
    const rowGapPx = Number.parseInt(gapMatch[1], 10);
    const colGapPx = Number.parseInt(gapMatch[2], 10);
    const tileHeightPx = Number.parseInt(heightMatch[1], 10);
    assert.equal(colGapPx, GRID_COL_GAP_PX);
    assert.equal(tileHeightPx + rowGapPx, GRID_ROW_HEIGHT_PX, "tile height + grid row gap must equal GRID_ROW_HEIGHT_PX");
    assert.match(gridTileBlock[0], /box-sizing\s*:\s*border-box/);
    assert.match(gridTileBlock[0], /overflow\s*:\s*hidden/);
});
