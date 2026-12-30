// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * DOM thumbnail view bindings for `stratomicon-files`: high-priority Inspector / Quick Preview
 * stage bindings and shared post-mount `IntersectionObserver` pane scopes.
 */

const EAGER_FALLBACK_CAP = 48;
const OBSERVER_ROOT_MARGIN = "200px 0px";

/**
 * Creates a managed high-priority Inspector / Quick Preview stage thumbnail binding with
 * strict error reporting and an optional manual Retry button.
 * @param {ManagedInspectorBindingOptions} options Stage binding options.
 * @returns {InspectorThumbnailBinding}
 */
export function createManagedInspectorThumbnailBinding(options) {
    const {
        activeInspectorBindings,
        documentObject,
        entry,
        helpers,
        isServiceDead,
        mode,
        onReady,
        placeholderElement,
        preserveAnimation = true,
        requestThumbnail,
        size = "lg",
        stageElement,
        targetOverride = null,
        ui,
    } = options;
    const imgElement = /** @type {HTMLImageElement} */ (documentObject.createElement("img"));
    imgElement.className = "sf-inspector-thumb-img";
    imgElement.alt = "";
    imgElement.decoding = "async";
    imgElement.draggable = false;
    imgElement.hidden = true;
    stageElement.appendChild(imgElement);

    /** @type {AbortController | null} */
    let inflightAbort = null;
    /** @type {(() => void) | null} */
    let activeRelease = null;
    /** @type {HTMLElement | null} */
    let errorOverlay = null;
    /** @type {HTMLElement | null} */
    let animatedBadge = null;
    let disposed = false;
    let trimmed = false;
    let generation = 0;

    const clearRelease = () => {
        if (activeRelease !== null) {
            const release = activeRelease;
            activeRelease = null;
            release();
        }
    };

    const abortInflight = () => {
        if (inflightAbort !== null) {
            try {
                inflightAbort.abort();
            } catch {
                // Ignore abort failures on teardown.
            }
            inflightAbort = null;
        }
    };

    const removeOverlays = () => {
        errorOverlay?.remove();
        errorOverlay = null;
        animatedBadge?.remove();
        animatedBadge = null;
    };

    const resetToPlaceholder = () => {
        clearRelease();
        imgElement.removeAttribute("src");
        imgElement.hidden = true;
        if (placeholderElement) {
            placeholderElement.hidden = false;
        }
    };

    const renderErrorState = (code, message) => {
        removeOverlays();
        resetToPlaceholder();
        stageElement.setAttribute("data-sf-thumb-state", "error");
        stageElement.setAttribute("data-sf-thumb-error-code", code);
        stageElement.removeAttribute("data-sf-thumb-animated");
        const overlay = buildInspectorErrorOverlay(documentObject, ui, helpers, code, message, () => {
            void load(true);
        });
        errorOverlay = overlay;
        stageElement.appendChild(overlay);
    };

    const load = async (bypassErrorCache = false) => {
        if (disposed || trimmed || isServiceDead()) {
            return;
        }
        const loadGeneration = ++generation;
        abortInflight();
        removeOverlays();
        const controller = new AbortController();
        inflightAbort = controller;
        stageElement.setAttribute("data-sf-thumb-state", "loading");
        stageElement.removeAttribute("data-sf-thumb-error-code");
        try {
            const revisionToken = targetOverride ? null : buildEntryRevisionToken(entry);
            const result = await requestThumbnail({
                bypassErrorCache,
                ...(revisionToken !== null ? { cacheBustToken: revisionToken } : {}),
                entry: targetOverride ? undefined : entry,
                mode,
                preserveAnimation,
                priority: "high",
                signal: controller.signal,
                size,
                target: targetOverride,
            });
            if (disposed || trimmed || isServiceDead() || loadGeneration !== generation) {
                if (result.status === "ready") {
                    result.release();
                }
                return;
            }
            if (result.status === "unsupported") {
                resetToPlaceholder();
                stageElement.setAttribute("data-sf-thumb-state", "unsupported");
                stageElement.removeAttribute("data-sf-thumb-animated");
                return;
            }
            clearRelease();
            activeRelease = result.release;
            imgElement.src = result.url;
            imgElement.hidden = false;
            if (placeholderElement) {
                placeholderElement.hidden = true;
            }
            stageElement.setAttribute("data-sf-thumb-state", "ready");
            stageElement.setAttribute("data-sf-thumb-animated", result.animated ? "true" : "false");
            if (result.animated) {
                const badge = documentObject.createElement("span");
                badge.className = "sf-thumb-badge sf-thumb-badge-anim";
                badge.setAttribute("data-sf-thumb-animated-badge", "true");
                badge.textContent = "ANIM";
                animatedBadge = badge;
                stageElement.appendChild(badge);
            }
            onReady?.(result);
        } catch (error) {
            if (
                disposed ||
                trimmed ||
                isServiceDead() ||
                loadGeneration !== generation ||
                controller.signal.aborted
            ) {
                return;
            }
            renderErrorState(helpers.extractErrorCode(error), helpers.extractErrorMessage(error));
        } finally {
            if (inflightAbort === controller) {
                inflightAbort = null;
            }
        }
    };

    /** @type {InspectorThumbnailBinding} */
    const binding = {
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            generation += 1;
            abortInflight();
            removeOverlays();
            resetToPlaceholder();
            clearThumbnailStateAttrs(stageElement);
            imgElement.remove();
            activeInspectorBindings.delete(binding);
        },
        restoreIfTrimmed(restoreOptions = {}) {
            if (disposed || !trimmed || isServiceDead()) {
                return;
            }
            if (restoreOptions?.requireVisible && !isThumbnailHostVisibleForRestore(stageElement)) {
                return;
            }
            trimmed = false;
            void load(false);
        },
        retry() {
            if (!disposed && !isServiceDead()) {
                trimmed = false;
                void load(true);
            }
        },
        trimMemory() {
            if (disposed || trimmed) {
                return;
            }
            trimmed = true;
            generation += 1;
            abortInflight();
            removeOverlays();
            resetToPlaceholder();
            clearThumbnailStateAttrs(stageElement);
        },
    };

    activeInspectorBindings.add(binding);
    void load(false);
    return binding;
}

/**
 * Creates a pane-scoped lazy `IntersectionObserver` thumbnail coordinator for List and Grid
 * views, supporting virtualized slice teardown, offscreen trimming, and visibility restore.
 * @param {ManagedPaneScopeOptions} options Scope dependencies.
 * @returns {PaneThumbnailScope}
 */
export function createManagedPaneThumbnailScope(options) {
    const {
        activePaneScopes,
        globalObject,
        helpers,
        isServiceDead,
        requestThumbnail,
        scrollContainer,
    } = options;
    /** @type {Array<ManagedPaneSlot>} */
    const slots = [];
    /** @type {WeakMap<Element, ManagedPaneSlot>} */
    const slotByTarget = new WeakMap();
    /** @type {IntersectionObserver | null} */
    let observer = null;
    let disposed = false;
    let observed = false;
    let trimmed = false;

    const disconnectObserver = () => {
        if (observer !== null) {
            try {
                observer.disconnect();
            } catch {
                // Ignore observer disconnect errors in minimal DOMs.
            }
            observer = null;
        }
    };

    const detachSlot = (slot) => {
        slot.generation += 1;
        if (slot.abortController !== null) {
            try {
                slot.abortController.abort();
            } catch {
                // Ignore abort failures on detach.
            }
            slot.abortController = null;
        }
        if (slot.release !== null) {
            const release = slot.release;
            slot.release = null;
            release();
        }
        slot.imageElement.removeAttribute("src");
        slot.imageElement.hidden = true;
        if (slot.placeholderElement) {
            slot.placeholderElement.hidden = false;
        }
        clearThumbnailStateAttrs(slot.tileElement ?? slot.imageElement);
        slot.loaded = false;
        slot.onDetach?.();
    };

    const loadSlot = async (slot) => {
        if (disposed || trimmed || isServiceDead() || slot.loaded) {
            return;
        }
        slot.loaded = true;
        const loadGeneration = ++slot.generation;
        const controller = new AbortController();
        slot.abortController = controller;
        const hostNode = slot.tileElement ?? slot.imageElement;
        hostNode.setAttribute("data-sf-thumb-state", "loading");
        hostNode.removeAttribute("data-sf-thumb-error-code");
        try {
            const revisionToken = buildEntryRevisionToken(slot.entry);
            const result = await requestThumbnail({
                ...(revisionToken !== null ? { cacheBustToken: revisionToken } : {}),
                entry: slot.entry,
                mode: slot.mode,
                preserveAnimation: slot.preserveAnimation,
                priority: "normal",
                signal: controller.signal,
                size: slot.size,
            });
            if (disposed || trimmed || isServiceDead() || loadGeneration !== slot.generation) {
                if (result.status === "ready") {
                    result.release();
                }
                return;
            }
            if (result.status === "unsupported") {
                slot.imageElement.removeAttribute("src");
                slot.imageElement.hidden = true;
                if (slot.placeholderElement) {
                    slot.placeholderElement.hidden = false;
                }
                hostNode.setAttribute("data-sf-thumb-state", "unsupported");
                hostNode.removeAttribute("data-sf-thumb-animated");
                slot.onUnsupported?.(result);
                return;
            }
            if (slot.release !== null) {
                slot.release();
            }
            slot.release = result.release;
            slot.imageElement.src = result.url;
            slot.imageElement.hidden = false;
            if (slot.placeholderElement) {
                slot.placeholderElement.hidden = true;
            }
            hostNode.setAttribute("data-sf-thumb-state", "ready");
            hostNode.setAttribute("data-sf-thumb-animated", result.animated ? "true" : "false");
            slot.onReady?.(result);
        } catch (error) {
            if (
                disposed ||
                trimmed ||
                isServiceDead() ||
                loadGeneration !== slot.generation ||
                controller.signal.aborted
            ) {
                return;
            }
            slot.imageElement.removeAttribute("src");
            slot.imageElement.hidden = true;
            if (slot.placeholderElement) {
                slot.placeholderElement.hidden = false;
            }
            const code = helpers.extractErrorCode(error);
            hostNode.setAttribute("data-sf-thumb-state", "error");
            hostNode.setAttribute("data-sf-thumb-error-code", code);
            slot.onError?.(error, code);
        } finally {
            if (slot.abortController === controller) {
                slot.abortController = null;
            }
        }
    };

    const removeSlotForTarget = (observeTarget) => {
        if (!observeTarget) {
            return;
        }
        const existingSlot = slotByTarget.get(observeTarget);
        if (!existingSlot) {
            return;
        }
        if (observer !== null && typeof observer.unobserve === "function") {
            try {
                observer.unobserve(observeTarget);
            } catch {
                // Ignore observer unobserve errors in minimal DOMs.
            }
        }
        detachSlot(existingSlot);
        const existingIndex = slots.indexOf(existingSlot);
        if (existingIndex >= 0) {
            slots.splice(existingIndex, 1);
        }
        slotByTarget.delete(observeTarget);
    };

    const startObservation = () => {
        if (disposed || trimmed || isServiceDead() || slots.length === 0) {
            return;
        }
        disconnectObserver();
        const ObserverCtor = /** @type {typeof IntersectionObserver | undefined} */ (
            globalObject?.IntersectionObserver
        );
        if (typeof ObserverCtor === "function") {
            const nextObserver = new ObserverCtor(
                (entries) => {
                    if (disposed || trimmed || isServiceDead()) {
                        return;
                    }
                    for (const intersection of entries) {
                        const slot = slotByTarget.get(intersection.target);
                        if (!slot) {
                            continue;
                        }
                        if (intersection.isIntersecting) {
                            void loadSlot(slot);
                        } else if (slot.loaded || slot.abortController !== null) {
                            detachSlot(slot);
                        }
                    }
                },
                { root: scrollContainer ?? null, rootMargin: OBSERVER_ROOT_MARGIN }
            );
            observer = nextObserver;
            for (const slot of slots) {
                nextObserver.observe(slot.observeTarget);
            }
            return;
        }
        const cap = Math.min(slots.length, EAGER_FALLBACK_CAP);
        for (let index = 0; index < cap; index += 1) {
            void loadSlot(slots[index]);
        }
    };

    /** @type {PaneThumbnailScope} */
    const scope = {
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            disconnectObserver();
            for (const slot of slots) {
                detachSlot(slot);
                slotByTarget.delete(slot.observeTarget);
            }
            slots.length = 0;
            activePaneScopes.delete(scope);
        },
        observeAll() {
            if (disposed) {
                return;
            }
            observed = true;
            if (trimmed) {
                return;
            }
            startObservation();
        },
        registerSlot(slotSpec) {
            if (disposed) {
                return;
            }
            const observeTarget = slotSpec.tileElement ?? slotSpec.imageElement;
            removeSlotForTarget(observeTarget);
            slotSpec.imageElement.decoding = "async";
            slotSpec.imageElement.draggable = false;
            slotSpec.imageElement.hidden = true;
            /** @type {ManagedPaneSlot} */
            const slot = {
                abortController: null,
                entry: slotSpec.entry,
                generation: 0,
                imageElement: slotSpec.imageElement,
                loaded: false,
                mode: slotSpec.mode,
                observeTarget,
                onDetach: slotSpec.onDetach,
                onError: slotSpec.onError,
                onReady: slotSpec.onReady,
                onUnsupported: slotSpec.onUnsupported,
                placeholderElement: slotSpec.placeholderElement ?? null,
                preserveAnimation: Boolean(slotSpec.preserveAnimation),
                release: null,
                size: helpers.normalizeSizeBucket(slotSpec.size),
                tileElement: slotSpec.tileElement ?? null,
            };
            slots.push(slot);
            slotByTarget.set(observeTarget, slot);
            if (observed && !trimmed) {
                if (observer !== null) {
                    observer.observe(observeTarget);
                } else if (typeof globalObject?.IntersectionObserver === "function") {
                    startObservation();
                } else if (slots.length <= EAGER_FALLBACK_CAP) {
                    void loadSlot(slot);
                }
            }
        },
        restoreIfTrimmed(restoreOptions = {}) {
            if (disposed || !trimmed || isServiceDead()) {
                return;
            }
            if (restoreOptions?.requireVisible) {
                const hostVisible = scrollContainer
                    ? isThumbnailHostVisibleForRestore(scrollContainer)
                    : slots.some((slot) => isThumbnailHostVisibleForRestore(slot.observeTarget));
                if (!hostVisible) {
                    return;
                }
            }
            trimmed = false;
            if (observed) {
                startObservation();
            }
        },
        trimMemory() {
            if (disposed || trimmed) {
                return;
            }
            trimmed = true;
            disconnectObserver();
            for (const slot of slots) {
                detachSlot(slot);
            }
        },
        unregisterSlot(observeTarget) {
            if (disposed || !observeTarget) {
                return;
            }
            removeSlotForTarget(observeTarget);
        },
    };

    activePaneScopes.add(scope);
    return scope;
}

/**
 * Builds the diagnostic caption + optional Retry button overlay for an Inspector thumbnail failure.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi> | null | undefined} ui Host UI namespace.
 * @param {ThumbnailBindingHelpers} helpers Shared error helpers.
 * @param {string} code Machine error code.
 * @param {string} message Fallback message text.
 * @param {() => void} onRetry Retry callback.
 * @returns {HTMLElement}
 */
function buildInspectorErrorOverlay(documentObject, ui, helpers, code, message, onRetry) {
    const overlay = documentObject.createElement("div");
    overlay.className = "sf-inspector-thumb-error";
    overlay.setAttribute("data-sf-thumb-error", code);
    const caption = documentObject.createElement("span");
    caption.className = "sf-inspector-thumb-error-text";
    caption.textContent = helpers.formatThumbnailErrorSummary(code, message);
    overlay.appendChild(caption);
    if (helpers.isRetryableThumbnailError(code) && ui?.components?.createButton) {
        const retryButton = ui.components.createButton(documentObject, {
            attrs: { "data-sf-thumb-retry": "true" },
            className: "sf-thumb-retry-btn",
            label: "Retry",
            onClick: onRetry,
            size: "xs",
            variant: "ghost",
        });
        overlay.appendChild(retryButton);
    }
    return overlay;
}

/**
 * Derives a compact revision token from `entry`'s size and mtime so disk edits bust host thumbnail pools.
 * @param {ExplorerEntry | null | undefined} entry Explorer entry metadata.
 * @returns {string | null}
 */
function buildEntryRevisionToken(entry) {
    if (!entry || typeof entry !== "object") {
        return null;
    }
    const hasSize = typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes);
    const hasMtime = typeof entry.modifiedAtMs === "number" && Number.isFinite(entry.modifiedAtMs);
    if (!hasSize && !hasMtime) {
        return null;
    }
    return `${hasSize ? entry.sizeBytes : "na"}:${hasMtime ? entry.modifiedAtMs : "na"}`;
}

/**
 * Clears thumbnail status attributes from `element` during detach, trim, or disposal.
 * @param {Element} element Target thumbnail host element.
 */
function clearThumbnailStateAttrs(element) {
    element.removeAttribute("data-sf-thumb-state");
    element.removeAttribute("data-sf-thumb-animated");
    element.removeAttribute("data-sf-thumb-error-code");
}

/**
 * Returns true when `element` is connected and not inside a `[hidden]`, `[inert]`,
 * `aria-hidden="true"`, or `.is-hidden-tile` ancestor subtree.
 * @param {Element | null | undefined} element Target thumbnail host element.
 * @returns {boolean}
 */
function isThumbnailHostVisibleForRestore(element) {
    if (!element || element.isConnected === false) {
        return false;
    }
    let current = /** @type {any} */ (element);
    while (current !== null && current !== undefined) {
        const hasAttr = typeof current.getAttribute === "function";
        if (
            current.hidden ||
            current.inert ||
            (hasAttr &&
                (current.getAttribute("hidden") !== null ||
                    current.getAttribute("inert") !== null ||
                    current.getAttribute("aria-hidden") === "true")) ||
            current.classList?.contains?.("is-hidden-tile")
        ) {
            return false;
        }
        current = current.parentNode ?? null;
    }
    return true;
}

/** @typedef {import("../adapters/fs_adapter.js").ExplorerEntry} ExplorerEntry */

/**
 * @typedef {{
 *   extractErrorCode: (error: unknown) => string,
 *   extractErrorMessage: (error: unknown) => string,
 *   formatThumbnailErrorSummary: (code: unknown, fallbackMessage?: unknown) => string,
 *   isRetryableThumbnailError: (code: unknown) => boolean,
 *   normalizeSizeBucket: (rawSize: unknown) => ThumbnailSizeBucket,
 * }} ThumbnailBindingHelpers
 */

/**
 * @typedef {{
 *   abortController: AbortController | null,
 *   entry: ExplorerEntry,
 *   generation: number,
 *   imageElement: HTMLImageElement,
 *   loaded: boolean,
 *   mode: "system" | "vault",
 *   observeTarget: Element,
 *   onDetach?: () => void,
 *   onError?: (error: unknown, code: string) => void,
 *   onReady?: (result: Extract<ThumbnailClientResult, { status: "ready" }>) => void,
 *   onUnsupported?: (result: Extract<ThumbnailClientResult, { status: "unsupported" }>) => void,
 *   placeholderElement: HTMLElement | null,
 *   preserveAnimation: boolean,
 *   release: (() => void) | null,
 *   size: ThumbnailSizeBucket,
 *   tileElement: HTMLElement | null,
 * }} ManagedPaneSlot
 */

/**
 * @typedef {{
 *   entry: ExplorerEntry,
 *   imageElement: HTMLImageElement,
 *   mode: "system" | "vault",
 *   onDetach?: () => void,
 *   onError?: (error: unknown, code: string) => void,
 *   onReady?: (result: Extract<ThumbnailClientResult, { status: "ready" }>) => void,
 *   onUnsupported?: (result: Extract<ThumbnailClientResult, { status: "unsupported" }>) => void,
 *   placeholderElement?: HTMLElement | null,
 *   preserveAnimation?: boolean,
 *   size: ThumbnailSizeBucket,
 *   tileElement?: HTMLElement | null,
 * }} PaneThumbnailSlotSpec
 */

/**
 * @typedef {{
 *   requireVisible?: boolean,
 * }} ThumbnailRestoreOptions
 */

/**
 * @typedef {{
 *   dispose: () => void,
 *   observeAll: () => void,
 *   registerSlot: (slotSpec: PaneThumbnailSlotSpec) => void,
 *   restoreIfTrimmed: (options?: ThumbnailRestoreOptions) => void,
 *   trimMemory: () => void,
 *   unregisterSlot: (observeTarget: Element | null | undefined) => void,
 * }} PaneThumbnailScope
 */

/**
 * @typedef {{
 *   dispose: () => void,
 *   restoreIfTrimmed: (options?: ThumbnailRestoreOptions) => void,
 *   retry: () => void,
 *   trimMemory: () => void,
 * }} InspectorThumbnailBinding
 */

/**
 * @typedef {{
 *   documentObject: Document,
 *   entry: ExplorerEntry,
 *   mode: "system" | "vault",
 *   onReady?: (result: Extract<ThumbnailClientResult, { status: "ready" }>) => void,
 *   placeholderElement?: HTMLElement | null,
 *   preserveAnimation?: boolean,
 *   size?: ThumbnailSizeBucket,
 *   stageElement: HTMLElement,
 *   targetOverride?: ThumbnailTarget | null,
 *   ui?: Readonly<StratomiconUiApi> | null,
 * }} InspectorStageBindOptions
 */

/**
 * @typedef {InspectorStageBindOptions & {
 *   activeInspectorBindings: Set<InspectorThumbnailBinding>,
 *   helpers: ThumbnailBindingHelpers,
 *   isServiceDead: () => boolean,
 *   requestThumbnail: (request: import("../ops/file_browser_thumbnails.js").ThumbnailRequestParams) => Promise<ThumbnailClientResult>,
 * }} ManagedInspectorBindingOptions
 */

/**
 * @typedef {{
 *   activePaneScopes: Set<PaneThumbnailScope>,
 *   globalObject: Record<string, any> | undefined,
 *   helpers: ThumbnailBindingHelpers,
 *   isServiceDead: () => boolean,
 *   requestThumbnail: (request: import("../ops/file_browser_thumbnails.js").ThumbnailRequestParams) => Promise<ThumbnailClientResult>,
 *   scrollContainer: HTMLElement | null,
 * }} ManagedPaneScopeOptions
 */
