// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Quick Preview (`Space`) modal renderer displaying `renderDetailsInspector`, live Open With
 * controls, cached Tier B preview validation, and lifecycle-guarded async teardown.
 */

import { buildPreviewCacheKey, resolveThumbnailTarget } from "../domain/file_browser_thumbnail_policy.js";
import { getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import { disposeInspectorThumbnails, renderDetailsInspector } from "./file_browser_inspector_view.js";

/**
 * Opens the `Space` Quick Preview modal rendering `renderDetailsInspector` and live Open With controls.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 */
export function openEntryPreviewModal(options) {
    if (options?.lifecycleSignal?.aborted || typeof options?.overlays?.showCustomModal !== "function") {
        return;
    }
    /** @type {{ close: () => void } | null} */
    let modalHandle = null;
    modalHandle = options.overlays.showCustomModal({
        body: (container) => mountPreviewModalBody(options, container, () => modalHandle?.close()),
        title: options.entry.name,
        width: "lg",
    });
}

/**
 * Wires the Open With selector and primary open button inside the Quick Preview modal using a
 * per-render abort signal so inspector DOM reuse never attaches duplicate listeners.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {ReadonlyArray<SystemAppInfo>} apps Available Open With apps.
 * @param {AbortSignal} controlsSignal Per-render abort signal.
 * @param {() => void} closeModal Callback closing the active modal.
 * @param {(nextAppId: string | null) => void} onSelectApp Callback persisting user-selected app ID across re-renders.
 */
function bindPreviewModalControls(options, container, apps, controlsSignal, closeModal, onSelectApp) {
    const { entry, onOpenEntry } = options;
    const selectElement = /** @type {HTMLSelectElement | null} */ (
        container.querySelector("[data-sf-opens-with]")
    );
    const openButton = /** @type {HTMLButtonElement | null} */ (
        container.querySelector("[data-sf-inspector-open]")
    );
    if (openButton && entry.trashId !== null) {
        openButton.disabled = true;
    }
    selectElement?.addEventListener(
        "change",
        () => {
            onSelectApp(selectElement.value.length > 0 ? selectElement.value : null);
            syncPreviewOpenButtonLabel(openButton, apps, selectElement.value, Boolean(options.useFileHandling));
        },
        { signal: controlsSignal }
    );
    openButton?.addEventListener(
        "click",
        () => handlePreviewOpenClick(entry, selectElement, closeModal, onOpenEntry),
        { signal: controlsSignal }
    );
}

/**
 * Handles clicking the primary Open button inside Quick Preview for non-trashed entries.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {HTMLSelectElement | null} selectElement Optional Open With app selector.
 * @param {() => void} closeModal Callback closing the active modal.
 * @param {PreviewModalOptions["onOpenEntry"]} onOpenEntry Open handler.
 */
function handlePreviewOpenClick(entry, selectElement, closeModal, onOpenEntry) {
    if (entry.trashId !== null) {
        return;
    }
    const chosenAppId =
        selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
            ? selectElement.value
            : null;
    closeModal();
    void onOpenEntry(entry, chosenAppId);
}

/**
 * Lazily fetches Open With applications for the Quick Preview modal and re-renders when still open.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {string} entryPath Previewed file path.
 * @param {AbortSignal} previewSignal Modal-scoped abort signal.
 * @param {AbortSignal | null | undefined} lifecycleSignal Plugin lifecycle abort signal.
 * @param {(apps: ReadonlyArray<SystemAppInfo>) => void} renderBody Modal re-render callback.
 */
async function loadPreviewOpenWithApps(adapter, entryPath, previewSignal, lifecycleSignal, renderBody) {
    const loadedApps = await adapter.listOpenWithApps(entryPath).catch(() => []);
    if (!previewSignal.aborted && !lifecycleSignal?.aborted && loadedApps.length > 0) {
        renderBody(loadedApps);
    }
}

/**
 * Mounts the Quick Preview inspector body, binds Open With controls with per-render listener cleanup,
 * preserves `selectedAppId` across async preview updates, closes cleanly on lifecycle abort,
 * and lazily loads desktop apps/previews.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {() => void} closeModal Callback closing the active modal.
 * @returns {() => void}
 */
function mountPreviewModalBody(options, container, closeModal) {
    const { adapter, documentObject, entry, lifecycleSignal, state } = options;
    const previewAbort = new AbortController();
    /** @type {AbortController | null} */
    let controlsAbort = null;
    let currentApps =
        state.pane.openWithAppsPath === entry.path ? state.pane.openWithApps : [];
    let currentPreview = resolveInitialCachedPreview(state, entry);
    let selectedAppId =
        state.pane.openWithAppsPath === entry.path ? state.pane.selectedOpenWithAppId : null;

    const handleLifecycleAbort = () => {
        controlsAbort?.abort();
        controlsAbort = null;
        previewAbort.abort();
        closeModal();
    };
    lifecycleSignal?.addEventListener?.("abort", handleLifecycleAbort, {
        once: true,
        signal: previewAbort.signal,
    });

    const renderBody = (apps, preview) => {
        if (previewAbort.signal.aborted || lifecycleSignal?.aborted) {
            return;
        }
        currentApps = apps;
        currentPreview = preview;
        controlsAbort?.abort();
        controlsAbort = new AbortController();
        renderDetailsInspector(documentObject, state.ui, container, {
            capabilities: state.capabilities,
            inQuickPreview: true,
            openWithApps: apps,
            preview,
            selectedAppId,
            selectedEntries: [entry],
            thumbnailService: state.thumbnailService ?? null,
            useFileHandling: Boolean(options.useFileHandling),
        });
        bindPreviewModalControls(
            options,
            container,
            apps,
            controlsAbort.signal,
            closeModal,
            (nextAppId) => {
                selectedAppId = nextAppId;
            }
        );
    };

    renderBody(currentApps, currentPreview);
    if (shouldFetchPreviewApps(currentApps, entry, state.capabilities)) {
        void loadPreviewOpenWithApps(adapter, entry.path, previewAbort.signal, lifecycleSignal, (loadedApps) => {
            renderBody(loadedApps, currentPreview);
        });
    }
    if (currentPreview === null && state.thumbnailService?.hasPreviews) {
        void state.thumbnailService
            .inspectEntryPreview(entry, state.capabilities.mode, { signal: previewAbort.signal })
            .then((loadedPreview) => {
                if (!previewAbort.signal.aborted && !lifecycleSignal?.aborted && loadedPreview !== null) {
                    renderBody(currentApps, loadedPreview);
                }
            })
            .catch(() => {});
    }
    return () => {
        lifecycleSignal?.removeEventListener?.("abort", handleLifecycleAbort);
        controlsAbort?.abort();
        controlsAbort = null;
        previewAbort.abort();
        disposeInspectorThumbnails(container);
    };
}

/**
 * Resolves a fresh cached Tier B preview from `state.pane`, validating `inspectorPreviewKey`
 * against `buildPreviewCacheKey(target, entry)` when available so in-place modified files never
 * display stale Quick Previews, and falling back to `inspectorPreviewPath` only when key is absent.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Runtime explorer state.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @returns {FilePreview | null}
 */
function resolveInitialCachedPreview(state, entry) {
    const cachedPreview = state.pane.inspectorPreview ?? null;
    if (cachedPreview === null) {
        return null;
    }
    const cachedKey = state.pane.inspectorPreviewKey;
    if (typeof cachedKey === "string" && cachedKey.length > 0) {
        const target = resolveThumbnailTarget(entry, state.capabilities.mode);
        if (target === null) {
            return null;
        }
        return cachedKey === buildPreviewCacheKey(target, entry) ? cachedPreview : null;
    }
    return state.pane.inspectorPreviewPath === entry.path ? cachedPreview : null;
}

/**
 * Returns true when Quick Preview should lazily load desktop Open With apps for `entry`.
 * @param {ReadonlyArray<SystemAppInfo>} initialApps Cached apps already present on pane state.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @returns {boolean}
 */
function shouldFetchPreviewApps(initialApps, entry, capabilities) {
    return initialApps.length === 0 && !entry.isDir && entry.trashId === null && capabilities.canOpenWith;
}

/**
 * Updates the Quick Preview open button label to match the newly chosen Open With app.
 * @param {HTMLButtonElement | null} openButton Primary open button.
 * @param {ReadonlyArray<SystemAppInfo>} apps Available Open With apps.
 * @param {string} selectedAppId Currently selected app identifier.
 * @param {boolean} [useFileHandling] True when default empty option uses Stratomicon File handling.
 */
function syncPreviewOpenButtonLabel(openButton, apps, selectedAppId, useFileHandling = false) {
    const selectedApp = apps.find((app) => app.id === selectedAppId) ?? null;
    const labelNode = openButton ? getFirstElementChild(openButton) : null;
    if (!labelNode) {
        return;
    }
    if (selectedApp) {
        labelNode.textContent = `Open with ${selectedApp.name}`;
    } else if (useFileHandling) {
        labelNode.textContent = "Open";
    }
}

/**
 * @typedef {{
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry,
 *   lifecycleSignal: AbortSignal,
 *   onOpenEntry: (entry: import("../adapters/fs_adapter.js").ExplorerEntry, appId: string | null) => Promise<void>,
 *   overlays: UiOverlayService,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   useFileHandling?: boolean,
 * }} PreviewModalOptions
 */
