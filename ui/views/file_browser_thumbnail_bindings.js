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
 * strict error reporting, image decode error recovery, and an optional manual Retry button.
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
    const bindingAbort = new AbortController();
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
    let loadedGeneration = 0;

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
        loadedGeneration = 0;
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

    imgElement.addEventListener(
        "error",
        () => {
            if (disposed || trimmed || isServiceDead() || loadedGeneration === 0 || loadedGeneration !== generation) {
                return;
            }
            loadedGeneration = 0;
            renderErrorState("thumbnail_load_failed", "Thumbnail image failed to decode.");
        },
        { signal: bindingAbort.signal }
    );

    const load = async (bypassErrorCache = false) => {
        if (disposed || trimmed || isServiceDead()) {
            return;
        }
        const loadGeneration = ++generation;
        loadedGeneration = 0;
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
            loadedGeneration = loadGeneration;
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
                if (loadGeneration === generation) {
                    resetToPlaceholder();
                }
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
            bindingAbort.abort();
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
 * views, supporting batched post-mount observation, virtualized slice teardown, `O(1)` slot
 * registration/removal, image decode error recovery, offscreen trimming, and visibility restore.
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
    /** @type {Set<ManagedPaneSlot>} */
    const slots = new Set();
    /** @type {Set<ManagedPaneSlot>} */
    const pendingBatchSlots = new Set();
    /** @type {WeakMap<Element, ManagedPaneSlot>} */
    const slotByTarget = new WeakMap();
    /** @type {IntersectionObserver | null} */
    let observer = null;
    let batchDepth = 0;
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
        slot.readyGeneration = 0;
        if (slot.abortController !== null) {
            try {
                slot.abortController.abort();
            } catch {
                // Ignore abort failures on detach.
            }
            slot.abortController = null;
        }
        releaseSlotHandle(slot);
        slot.imageElement.removeAttribute("src");
        slot.imageElement.hidden = true;
        if (slot.placeholderElement) {
            slot.placeholderElement.hidden = false;
        }
        clearThumbnailStateAttrs(slot.tileElement ?? slot.imageElement);
        slot.loaded = false;
        slot.onDetach?.();
    };

    const transitionSlotToError = (slot, error, code) => {
        slot.readyGeneration = 0;
        releaseSlotHandle(slot);
        slot.imageElement.removeAttribute("src");
        slot.imageElement.hidden = true;
        if (slot.placeholderElement) {
            slot.placeholderElement.hidden = false;
        }
        const hostNode = slot.tileElement ?? slot.imageElement;
        hostNode.setAttribute("data-sf-thumb-state", "error");
        hostNode.setAttribute("data-sf-thumb-error-code", code);
        hostNode.removeAttribute("data-sf-thumb-animated");
        slot.onError?.(error, code);
    };

    const loadSlot = async (slot) => {
        if (disposed || trimmed || isServiceDead() || slot.loaded) {
            return;
        }
        slot.loaded = true;
        const loadGeneration = ++slot.generation;
        slot.readyGeneration = 0;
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
            releaseSlotHandle(slot);
            slot.release = result.release;
            slot.readyGeneration = loadGeneration;
            slot.imageElement.src = result.url;
            slot.imageElement.hidden = false;
            if (slot.placeholderElement) {
                slot.placeholderElement.hidden = true;
            }
            hostNode.setAttribute("data-sf-thumb-state", "ready");
            hostNode.setAttribute("data-sf-thumb-animated", result.animated ? "true" : "false");
            slot.onReady?.(result);
        } catch (error) {
            if (loadGeneration === slot.generation) {
                slot.readyGeneration = 0;
                releaseSlotHandle(slot);
            }
            if (
                disposed ||
                trimmed ||
                isServiceDead() ||
                loadGeneration !== slot.generation ||
                controller.signal.aborted
            ) {
                return;
            }
            const code = helpers.extractErrorCode(error);
            transitionSlotToError(slot, error, code);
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
        pendingBatchSlots.delete(existingSlot);
        if (observer !== null && typeof observer.unobserve === "function") {
            try {
                observer.unobserve(observeTarget);
            } catch {
                // Ignore observer unobserve errors in minimal DOMs.
            }
        }
        existingSlot.imageElement.removeEventListener("error", existingSlot.onImageError);
        detachSlot(existingSlot);
        slots.delete(existingSlot);
        slotByTarget.delete(observeTarget);
    };

    const startObservation = () => {
        if (disposed || trimmed || isServiceDead() || slots.size === 0) {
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
        let started = 0;
        for (const slot of slots) {
            if (started >= EAGER_FALLBACK_CAP) {
                break;
            }
            started += 1;
            void loadSlot(slot);
        }
    };

    const observeSingleSlotNow = (slot) => {
        if (observer !== null) {
            observer.observe(slot.observeTarget);
        } else if (typeof globalObject?.IntersectionObserver === "function") {
            startObservation();
        } else if (slots.size <= EAGER_FALLBACK_CAP) {
            void loadSlot(slot);
        }
    };

    /** @type {PaneThumbnailScope} */
    const scope = {
        beginBatch() {
            if (!disposed) {
                batchDepth += 1;
            }
        },
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            batchDepth = 0;
            pendingBatchSlots.clear();
            disconnectObserver();
            for (const slot of slots) {
                slot.imageElement.removeEventListener("error", slot.onImageError);
                detachSlot(slot);
                slotByTarget.delete(slot.observeTarget);
            }
            slots.clear();
            activePaneScopes.delete(scope);
        },
        flushBatch() {
            if (batchDepth > 0) {
                batchDepth -= 1;
            }
            if (disposed || trimmed) {
                pendingBatchSlots.clear();
                return;
            }
            if (batchDepth > 0 || !observed || pendingBatchSlots.size === 0) {
                return;
            }
            const queued = [...pendingBatchSlots];
            pendingBatchSlots.clear();
            if (observer !== null) {
                for (let index = 0; index < queued.length; index += 1) {
                    const slot = queued[index];
                    if (slots.has(slot)) {
                        observer.observe(slot.observeTarget);
                    }
                }
                return;
            }
            if (typeof globalObject?.IntersectionObserver === "function") {
                startObservation();
                return;
            }
            let eagerLoadedCount = 0;
            for (const slot of slots) {
                if (slot.loaded) {
                    eagerLoadedCount += 1;
                }
            }
            for (let index = 0; index < queued.length; index += 1) {
                if (eagerLoadedCount >= EAGER_FALLBACK_CAP) {
                    break;
                }
                const slot = queued[index];
                if (slots.has(slot) && !slot.loaded) {
                    eagerLoadedCount += 1;
                    void loadSlot(slot);
                }
            }
        },
        observeAll() {
            if (disposed) {
                return;
            }
            observed = true;
            pendingBatchSlots.clear();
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
                onImageError: () => {},
                onReady: slotSpec.onReady,
                onUnsupported: slotSpec.onUnsupported,
                placeholderElement: slotSpec.placeholderElement ?? null,
                preserveAnimation: Boolean(slotSpec.preserveAnimation),
                readyGeneration: 0,
                release: null,
                size: helpers.normalizeSizeBucket(slotSpec.size),
                tileElement: slotSpec.tileElement ?? null,
            };
            slot.onImageError = () => {
                if (
                    disposed ||
                    trimmed ||
                    isServiceDead() ||
                    slot.readyGeneration === 0 ||
                    slot.readyGeneration !== slot.generation
                ) {
                    return;
                }
                const decodeError = /** @type {Error & { code?: string }} */ (
                    new Error("Thumbnail image failed to decode.")
                );
                decodeError.code = "thumbnail_load_failed";
                transitionSlotToError(slot, decodeError, "thumbnail_load_failed");
            };
            slot.imageElement.addEventListener("error", slot.onImageError);
            slots.add(slot);
            slotByTarget.set(observeTarget, slot);
            if (observed && !trimmed) {
                if (batchDepth > 0) {
                    pendingBatchSlots.add(slot);
                } else {
                    observeSingleSlotNow(slot);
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
                    : hasVisiblePaneSlot(slots);
                if (!hostVisible) {
                    return;
                }
            }
            trimmed = false;
            pendingBatchSlots.clear();
            if (observed) {
                startObservation();
            }
        },
        retryErroredSlots() {
            if (disposed || trimmed || isServiceDead()) {
                return;
            }
            /** @type {Array<ManagedPaneSlot>} */
            const erroredSlots = [];
            for (const slot of slots) {
                const hostNode = slot.tileElement ?? slot.imageElement;
                if (hostNode.getAttribute("data-sf-thumb-state") === "error") {
                    erroredSlots.push(slot);
                }
            }
            if (erroredSlots.length === 0) {
                return;
            }
            for (let index = 0; index < erroredSlots.length; index += 1) {
                const slot = erroredSlots[index];
                detachSlot(slot);
                if (observed) {
                    if (observer !== null) {
                        try {
                            observer.unobserve(slot.observeTarget);
                        } catch {
                            // Ignore unobserve failures in minimal DOMs.
                        }
                        observer.observe(slot.observeTarget);
                    } else {
                        observeSingleSlotNow(slot);
                    }
                }
            }
        },
        trimMemory() {
            if (disposed || trimmed) {
                return;
            }
            trimmed = true;
            pendingBatchSlots.clear();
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
 * Clears thumbnail status attributes from `element` during detach, trim, or disposal.
 * @param {Element} element Target thumbnail host element.
 */
function clearThumbnailStateAttrs(element) {
    element.removeAttribute("data-sf-thumb-state");
    element.removeAttribute("data-sf-thumb-animated");
    element.removeAttribute("data-sf-thumb-error-code");
}

/**
 * Returns true when at least one registered pane slot target is visible for restore.
 * @param {ReadonlySet<ManagedPaneSlot>} slots Active registered pane slots.
 * @returns {boolean}
 */
function hasVisiblePaneSlot(slots) {
    for (const slot of slots) {
        if (isThumbnailHostVisibleForRestore(slot.observeTarget)) {
            return true;
        }
    }
    return false;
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

/**
 * Releases and nulls any acquired thumbnail handle stored on `slot`.
 * @param {ManagedPaneSlot} slot Managed pane thumbnail slot.
 */
function releaseSlotHandle(slot) {
    if (slot.release !== null) {
        const release = slot.release;
        slot.release = null;
        release();
    }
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
 *   onImageError: () => void,
 *   onReady?: (result: Extract<ThumbnailClientResult, { status: "ready" }>) => void,
 *   onUnsupported?: (result: Extract<ThumbnailClientResult, { status: "unsupported" }>) => void,
 *   placeholderElement: HTMLElement | null,
 *   preserveAnimation: boolean,
 *   readyGeneration: number,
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
 *   beginBatch?: () => void,
 *   dispose: () => void,
 *   flushBatch?: () => void,
 *   observeAll: () => void,
 *   registerSlot: (slotSpec: PaneThumbnailSlotSpec) => void,
 *   restoreIfTrimmed: (options?: ThumbnailRestoreOptions) => void,
 *   retryErroredSlots?: () => void,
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
