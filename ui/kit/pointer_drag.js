// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Generalized pointer-capture drag-and-drop controller supporting multi-item ghosts,
 * live Move vs Ctrl-Copy mode toggling, edge auto-scroll, Escape cancel, and cross-pane drops.
 */

const AUTO_SCROLL_EDGE_PX = 40;
const AUTO_SCROLL_STEP_PX = 14;
const CLICK_SUPPRESSION_WINDOW_MS = 250;
const DRAG_ACTIVATION_THRESHOLD_PX = 6;
const GHOST_OFFSET_X_PX = 14;
const GHOST_OFFSET_Y_PX = 12;

/**
 * Creates a leak-free pointer drag controller usable across split panes, breadcrumbs, and sidebars.
 * @param {{
 *   documentObject: Document,
 *   globalObject?: Record<string, any>,
 *   onDragStateChange?: (active: boolean) => void,
 *   onDrop: (dropPayload: PointerDropPayload) => void,
 *   resolveDropTarget: (pointerX: number, pointerY: number, session: PointerDragSnapshot) => ResolvedDropTarget | null,
 * }} options Controller dependencies and callbacks.
 * @returns {PointerDragController}
 */
export function createPointerDragController(options) {
    const documentObject = options.documentObject;
    const globalObject = options.globalObject ?? globalThis;
    const { onDragStateChange, onDrop, resolveDropTarget } = options;

    /** @type {ActiveDragSession | null} */
    let activeSession = null;
    let suppressClickUntil = 0;

    const detachSessionListeners = () => {
        documentObject.removeEventListener("pointermove", handlePointerMove);
        documentObject.removeEventListener("pointerup", handlePointerUp);
        documentObject.removeEventListener("pointercancel", handleCancel);
        documentObject.removeEventListener("keydown", handleKeyDown, true);
        documentObject.removeEventListener("keyup", handleKeyUp, true);
        if (typeof globalObject.removeEventListener === "function") {
            globalObject.removeEventListener("blur", handleCancel);
        }
    };

    const handleSuppressedClick = (event) => {
        documentObject.removeEventListener("click", handleSuppressedClick, true);
        if (Date.now() <= suppressClickUntil) {
            event.preventDefault();
            event.stopPropagation();
        }
        suppressClickUntil = 0;
    };

    const armClickSuppression = () => {
        suppressClickUntil = Date.now() + CLICK_SUPPRESSION_WINDOW_MS;
        documentObject.removeEventListener("click", handleSuppressedClick, true);
        documentObject.addEventListener("click", handleSuppressedClick, true);
    };

    const clearHighlight = (session) => {
        if (session.highlightedElement !== null) {
            session.highlightedElement.classList.remove("skit-drop-target");
            session.highlightedElement = null;
        }
    };

    const cancel = () => {
        detachSessionListeners();
        if (activeSession === null) {
            return;
        }
        const wasActive = activeSession.active;
        if (wasActive) {
            releasePointerCaptureSafely(activeSession.captureTarget, activeSession.pointerId);
        }
        clearHighlight(activeSession);
        activeSession.sourceElement?.classList?.remove("skit-dragging-source");
        if (activeSession.ghostElement?.parentNode) {
            activeSession.ghostElement.parentNode.removeChild(activeSession.ghostElement);
        }
        documentObject.body?.classList?.remove("skit-is-dragging");
        activeSession = null;
        if (wasActive && typeof onDragStateChange === "function") {
            onDragStateChange(false);
        }
    };

    const syncGhostContent = (session) => {
        if (!session.ghostElement || !session.ghostModeBadge) {
            return;
        }
        const modeText = session.resolvedTarget?.label
            ? session.resolvedTarget.label
            : session.mode === "copy"
              ? "Copy"
              : "Move";
        session.ghostModeBadge.textContent = modeText;
        session.ghostElement.classList.toggle("skit-drag-ghost-copy", session.mode === "copy");
    };

    const updateDropTarget = (pointerX, pointerY) => {
        if (activeSession === null || !Number.isFinite(pointerX) || !Number.isFinite(pointerY)) {
            return;
        }
        activeSession.lastPointerX = pointerX;
        activeSession.lastPointerY = pointerY;
        positionGhost(activeSession.ghostElement, pointerX, pointerY);

        const resolved = resolveDropTarget(pointerX, pointerY, {
            items: activeSession.items,
            mode: activeSession.mode,
            sourcePaneId: activeSession.sourcePaneId,
        });
        if (resolved?.scrollContainer) {
            applyEdgeAutoScroll(resolved.scrollContainer, pointerY);
        }
        clearHighlight(activeSession);
        activeSession.resolvedTarget = resolved;
        if (resolved?.element) {
            resolved.element.classList.add("skit-drop-target");
            activeSession.highlightedElement = resolved.element;
        }
        syncGhostContent(activeSession);
    };

    const handlePointerMove = (event) => {
        if (activeSession === null || !matchesSessionPointer(activeSession, event)) {
            return;
        }
        const pointerX = Number.isFinite(event.clientX) ? event.clientX : null;
        const pointerY = Number.isFinite(event.clientY) ? event.clientY : null;
        if (pointerX === null || pointerY === null) {
            return;
        }
        activeSession.mode = event.ctrlKey ? "copy" : "move";

        if (!activeSession.active) {
            const distance = Math.hypot(
                pointerX - activeSession.startPointerX,
                pointerY - activeSession.startPointerY
            );
            if (distance < DRAG_ACTIVATION_THRESHOLD_PX) {
                return;
            }
            activateDragSession(documentObject, activeSession, pointerX, pointerY);
            if (typeof onDragStateChange === "function") {
                onDragStateChange(true);
            }
        }
        updateDropTarget(pointerX, pointerY);
    };

    const handlePointerUp = (event) => {
        if (activeSession === null || !matchesSessionPointer(activeSession, event)) {
            return;
        }
        activeSession.mode = event.ctrlKey ? "copy" : "move";
        if (activeSession.active && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
            updateDropTarget(event.clientX, event.clientY);
        }
        const wasActive = activeSession.active;
        const resolvedTarget = activeSession.resolvedTarget;
        const payload = {
            items: [...activeSession.items],
            mode: activeSession.mode,
            sourcePaneId: activeSession.sourcePaneId,
            target: resolvedTarget ? resolvedTarget.target : null,
        };
        cancel();

        if (wasActive) {
            armClickSuppression();
            if (payload.target !== null) {
                onDrop(payload);
            }
        }
    };

    const handleCancel = () => {
        const wasActive = activeSession !== null && activeSession.active;
        cancel();
        if (wasActive) {
            armClickSuppression();
        }
    };

    const handleKeyDown = (event) => {
        if (activeSession === null) {
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
            return;
        }
        if (event.key === "Control" && activeSession.active) {
            activeSession.mode = "copy";
            updateDropTarget(activeSession.lastPointerX, activeSession.lastPointerY);
        }
    };

    const handleKeyUp = (event) => {
        if (activeSession !== null && activeSession.active && event.key === "Control") {
            activeSession.mode = "move";
            updateDropTarget(activeSession.lastPointerX, activeSession.lastPointerY);
        }
    };

    return {
        beginDrag(event, dragOptions) {
            cancel();
            if (Number.isFinite(event?.button) && event.button !== 0) {
                return;
            }
            const startPointerX = Number.isFinite(event?.clientX) ? event.clientX : null;
            const startPointerY = Number.isFinite(event?.clientY) ? event.clientY : null;
            if (
                startPointerX === null ||
                startPointerY === null ||
                !Array.isArray(dragOptions?.items) ||
                dragOptions.items.length === 0
            ) {
                return;
            }

            const pointerId = Number.isFinite(event?.pointerId) ? event.pointerId : null;
            const captureTarget = /** @type {HTMLElement | null} */ (
                event?.currentTarget ?? event?.target ?? null
            );

            activeSession = {
                active: false,
                captureTarget,
                ghostElement: null,
                ghostModeBadge: null,
                highlightedElement: null,
                items: [...dragOptions.items],
                label: dragOptions.label || `${dragOptions.items.length} items`,
                lastPointerX: startPointerX,
                lastPointerY: startPointerY,
                mode: event.ctrlKey ? "copy" : "move",
                pointerId,
                resolvedTarget: null,
                sourceElement: dragOptions.sourceElement ?? null,
                sourcePaneId: dragOptions.sourcePaneId ?? "left",
                startPointerX,
                startPointerY,
            };

            documentObject.addEventListener("pointermove", handlePointerMove);
            documentObject.addEventListener("pointerup", handlePointerUp);
            documentObject.addEventListener("pointercancel", handleCancel);
            documentObject.addEventListener("keydown", handleKeyDown, true);
            documentObject.addEventListener("keyup", handleKeyUp, true);
            if (typeof globalObject.addEventListener === "function") {
                globalObject.addEventListener("blur", handleCancel);
            }
        },
        cancel,
        dispose() {
            cancel();
            suppressClickUntil = 0;
            documentObject.removeEventListener("click", handleSuppressedClick, true);
        },
        isDragging() {
            return activeSession !== null && activeSession.active;
        },
        shouldSuppressClick() {
            return Date.now() <= suppressClickUntil;
        },
    };
}

/**
 * Transitions a pending pointer drag into active state and mounts the floating ghost pill.
 * @param {Document} documentObject DOM document factory.
 * @param {ActiveDragSession} session Active drag session.
 * @param {number} pointerX Current viewport X coordinate.
 * @param {number} pointerY Current viewport Y coordinate.
 */
function activateDragSession(documentObject, session, pointerX, pointerY) {
    session.active = true;
    capturePointerSafely(session.captureTarget, session.pointerId);
    session.sourceElement?.classList?.add("skit-dragging-source");
    documentObject.body?.classList?.add("skit-is-dragging");

    const ghost = documentObject.createElement("div");
    ghost.className = "skit-drag-ghost";

    const title = documentObject.createElement("span");
    title.className = "skit-drag-ghost-label";
    title.textContent = session.label;

    const badge = documentObject.createElement("span");
    badge.className = "skit-drag-ghost-mode";
    badge.textContent = session.mode === "copy" ? "Copy" : "Move";

    ghost.append(title, badge);
    if (documentObject.body) {
        documentObject.body.appendChild(ghost);
    }
    session.ghostElement = ghost;
    session.ghostModeBadge = badge;
    positionGhost(ghost, pointerX, pointerY);
}

/**
 * Scrolls `scrollContainer` when the pointer approaches its top or bottom edge during drag.
 * @param {HTMLElement} scrollContainer Scrollable container element.
 * @param {number} pointerY Pointer viewport Y coordinate.
 */
function applyEdgeAutoScroll(scrollContainer, pointerY) {
    if (typeof scrollContainer.getBoundingClientRect !== "function") {
        return;
    }
    const rect = scrollContainer.getBoundingClientRect();
    if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) {
        return;
    }
    if (pointerY - rect.top < AUTO_SCROLL_EDGE_PX) {
        scrollContainer.scrollTop = Math.max(0, scrollContainer.scrollTop - AUTO_SCROLL_STEP_PX);
    } else if (rect.bottom - pointerY < AUTO_SCROLL_EDGE_PX) {
        const maxScroll = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
        scrollContainer.scrollTop = Math.min(maxScroll, scrollContainer.scrollTop + AUTO_SCROLL_STEP_PX);
    }
}

/**
 * Captures the active pointer safely when supported by the host WebView.
 * @param {HTMLElement | null} target Capture element.
 * @param {number | null} pointerId Pointer identifier.
 */
function capturePointerSafely(target, pointerId) {
    if (!target || pointerId === null || typeof target.setPointerCapture !== "function") {
        return;
    }
    try {
        target.setPointerCapture(pointerId);
    } catch {
        // Synthetic or detached targets may decline pointer capture safely.
    }
}

/**
 * Checks whether an incoming pointer event belongs to `session`.
 * @param {ActiveDragSession} session Active drag session.
 * @param {PointerEvent} event Pointer event.
 * @returns {boolean}
 */
function matchesSessionPointer(session, event) {
    return (
        session.pointerId === null ||
        !Number.isFinite(event.pointerId) ||
        event.pointerId === session.pointerId
    );
}

/**
 * Positions the floating drag ghost near the pointer coordinates.
 * @param {HTMLElement | null} ghostElement Ghost DOM node.
 * @param {number} pointerX Pointer viewport X coordinate.
 * @param {number} pointerY Pointer viewport Y coordinate.
 */
function positionGhost(ghostElement, pointerX, pointerY) {
    if (!ghostElement) {
        return;
    }
    ghostElement.style.left = `${Math.round(pointerX + GHOST_OFFSET_X_PX)}px`;
    ghostElement.style.top = `${Math.round(pointerY + GHOST_OFFSET_Y_PX)}px`;
}

/**
 * Releases pointer capture safely when supported.
 * @param {HTMLElement | null} target Capture element.
 * @param {number | null} pointerId Pointer identifier.
 */
function releasePointerCaptureSafely(target, pointerId) {
    if (!target || pointerId === null || typeof target.releasePointerCapture !== "function") {
        return;
    }
    try {
        target.releasePointerCapture(pointerId);
    } catch {
        // Capture may already have been released on pointercancel.
    }
}

/**
 * @typedef {{
 *   items: Array<string>,
 *   mode: "copy" | "move",
 *   sourcePaneId: ViewportPaneId,
 * }} PointerDragSnapshot
 */

/**
 * @typedef {{
 *   element: Element,
 *   label?: string,
 *   scrollContainer?: HTMLElement | null,
 *   target: Record<string, any>,
 * }} ResolvedDropTarget
 */

/**
 * @typedef {{
 *   items: Array<string>,
 *   mode: "copy" | "move",
 *   sourcePaneId: ViewportPaneId,
 *   target: Record<string, any>,
 * }} PointerDropPayload
 */

/**
 * @typedef {{
 *   active: boolean,
 *   captureTarget: HTMLElement | null,
 *   ghostElement: HTMLElement | null,
 *   ghostModeBadge: HTMLElement | null,
 *   highlightedElement: Element | null,
 *   items: Array<string>,
 *   label: string,
 *   lastPointerX: number,
 *   lastPointerY: number,
 *   mode: "copy" | "move",
 *   pointerId: number | null,
 *   resolvedTarget: ResolvedDropTarget | null,
 *   sourceElement: HTMLElement | null,
 *   sourcePaneId: ViewportPaneId,
 *   startPointerX: number,
 *   startPointerY: number,
 * }} ActiveDragSession
 */

/**
 * @typedef {{
 *   beginDrag: (
 *     event: PointerEvent,
 *     dragOptions: {
 *       items: Array<string>,
 *       label: string,
 *       sourceElement?: HTMLElement | null,
 *       sourcePaneId?: ViewportPaneId,
 *     }
 *   ) => void,
 *   cancel: () => void,
 *   dispose: () => void,
 *   isDragging: () => boolean,
 *   shouldSuppressClick: () => boolean,
 * }} PointerDragController
 */
