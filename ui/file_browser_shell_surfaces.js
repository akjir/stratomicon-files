// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tile App Shell window surfaces, opt-in Left/Right drawers, in-window dual-pane split gutter,
 * per-pane tab strips, bottom status strip, Command Palette registrations, and standalone
 * Settings section mount for `stratomicon-files`.
 */

import {
    buildLeftFooterDom, buildLeftPanelDom, buildRightInspectorDom, buildSettingsDom,
    renderLeftFooterState, renderLeftSidebar, renderSettingsState,
} from "./file_browser_chrome_view.js";
import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import { bindPaneInteractions } from "./file_browser_interactions.js";
import {
    computeSelectionByteSummary, formatFileSize, getExplorerTabState, getLocationPath,
    normalizeConfigOptions, normalizeSortField, normalizeViewMode, OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES, OPTION_RESTORE_SESSION, OPTION_SESSION_LEFT_PATH,
    OPTION_SESSION_RIGHT_PATH, OPTION_SESSION_SPLIT, OPTION_SHOW_HIDDEN, OPTION_SORT_BY,
    OPTION_START_SPLIT, OPTION_VIEW_MODE, PLUGIN_ID, WINDOW_TYPE_ID,
} from "./file_browser_model.js";
import {
    buildPaneDom, disposePaneVirtualizer, renderPane, renderPaneTabs, syncPaneSelectionDom,
} from "./file_browser_pane_view.js";
import { loadNormalizedConfigOptions, persistConfigOption } from "./file_browser_session.js";
import { isRelevantConfigChange } from "./file_browser_shell_events.js";
import { findVisibleEntry, getSelectedEntries, resolvePaneViewMode, usesStratomiconFileHandling } from "./file_browser_state.js";
import { EMPTY_STRING_SET, getExplorerStyleScope, resolveEventElement } from "./file_browser_ui_helpers.js";
import { getActiveTab, getPane } from "./file_browser_workspace.js";
import { clampSplitRatio, hasHostWorkspaceStateApi } from "./file_browser_workspace_state.js";
import { createFsAdapter } from "./fs_adapter.js";

const LEFT_DRAWER_VIEW_ID = "files-places";
const RIGHT_DRAWER_VIEW_ID = "files-inspector";
const SPLIT_KEYBOARD_STEP = 0.05;

/**
 * Mounts the main `files-browser` Tile Window surface (in-window split shell, gutter, bottom status bar,
 * Left Places + footer drawer, Right Details Inspector drawer, external file drop hook, and commands).
 * @param {WindowSurfaceMountDeps} deps Window mount dependencies.
 * @returns {() => void}
 */
export function mountExplorerWindowSurface(deps) {
    const {
        controller, documentObject, dragController, globalObject, renderChromeOnly,
        renderPaneOnly, shell, state, windowContext,
    } = deps;
    const { container, windowShell } = windowContext;
    const scope = getExplorerStyleScope(state.ui);
    const windowController = new AbortController();
    const disposers = [];

    const surfaceRefs = buildWindowShellDom(documentObject, state.ui, scope);
    container.replaceChildren(surfaceRefs.root);
    state.windowSurfaceRefs = surfaceRefs;
    state.windowShell = windowShell;
    state.windowMounted = true;
    state.statusNode = surfaceRefs.statusSummary;

    bindSplitGutterResize({
        controller,
        documentObject,
        globalObject,
        gutter: surfaceRefs.splitGutter,
        signal: windowController.signal,
        splitShell: surfaceRefs.splitShell,
        state,
    });
    surfaceRefs.statusUndoButton.addEventListener(
        "click",
        () => {
            const undoHandler = state.statusUndoHandler;
            if (typeof undoHandler === "function") {
                controller.clearStatusFeedback();
                renderChromeOnly();
                undoHandler();
            }
        },
        { signal: windowController.signal }
    );

    const paneCleanups = { left: null, right: null };
    const ensurePaneMounted = (paneId) => {
        if (state.panes[paneId].refs) {
            return;
        }
        const hostSlot = paneId === "right" ? surfaceRefs.rightSlot : surfaceRefs.leftSlot;
        paneCleanups[paneId] = mountSinglePane({
            container: hostSlot,
            controller,
            documentObject,
            dragController,
            globalObject,
            paneId,
            renderPaneOnly,
            state,
        });
    };
    const unmountPane = (paneId) => {
        if (typeof paneCleanups[paneId] === "function") {
            paneCleanups[paneId]();
            paneCleanups[paneId] = null;
        }
    };

    const syncSplitLayout = () => {
        if (windowController.signal.aborted) {
            return;
        }
        ensurePaneMounted("left");
        const isSplit = Boolean(state.workspace.split);
        surfaceRefs.splitShell.classList.toggle("sf-split-active", isSplit);
        surfaceRefs.splitGutter.hidden = !isSplit;
        surfaceRefs.rightSlot.hidden = !isSplit;
        const clampedRatio = clampSplitRatio(state.splitRatio);
        surfaceRefs.splitGutter.setAttribute("aria-valuenow", String(Math.round(clampedRatio * 100)));
        if (isSplit) {
            const leftPct = `${(clampedRatio * 100).toFixed(2)}%`;
            const rightPct = `${((1 - clampedRatio) * 100).toFixed(2)}%`;
            surfaceRefs.leftSlot.style.flexBasis = leftPct;
            surfaceRefs.rightSlot.style.flexBasis = rightPct;
            ensurePaneMounted("right");
        } else {
            surfaceRefs.leftSlot.style.flexBasis = "100%";
            surfaceRefs.rightSlot.style.flexBasis = "";
            unmountPane("right");
        }
        syncWindowTabsAndHeader(documentObject, state, controller);
        renderChromeOnly();
    };
    surfaceRefs.syncSplitLayout = syncSplitLayout;

    const cleanupWindowSurface = () => {
        windowController.abort();
        state.windowMounted = false;
        unmountPane("right");
        unmountPane("left");
        for (const disposeEntry of disposers) {
            disposeEntry();
        }
        disposers.length = 0;
        if (state.windowSurfaceRefs === surfaceRefs) {
            state.windowSurfaceRefs = null;
            state.windowShell = null;
            state.statusNode = null;
        }
        if (surfaceRefs.root.parentNode === container) {
            container.replaceChildren();
        }
    };

    try {
        if (typeof windowShell?.registerDrawerView === "function") {
            disposers.push(
                windowShell.registerDrawerView("left", {
                    default: true,
                    icon: "folder",
                    id: LEFT_DRAWER_VIEW_ID,
                    mount: (drawerContainer) =>
                        mountCombinedLeftDrawer(
                            drawerContainer, documentObject, state, controller, dragController, renderChromeOnly
                        ),
                    order: 10,
                    title: "Places",
                })
            );
            disposers.push(
                windowShell.registerDrawerView("right", {
                    default: true,
                    icon: "file-text",
                    id: RIGHT_DRAWER_VIEW_ID,
                    mount: (drawerContainer) =>
                        mountRightInspectorSurface(drawerContainer, documentObject, state, controller, renderChromeOnly),
                    order: 10,
                    title: "Details",
                })
            );
        }
        if (typeof windowShell?.onExternalFileDrop === "function") {
            disposers.push(
                windowShell.onExternalFileDrop((payload) => controller.actions.handleExternalFileDrop(payload))
            );
        }
        if (typeof windowShell?.onCaptureCloseState === "function") {
            disposers.push(windowShell.onCaptureCloseState(() => controller.captureCloseState()));
        }
        registerExplorerCommands(shell, controller, state, disposers);
        syncSplitLayout();
    } catch (error) {
        cleanupWindowSurface();
        throw error;
    }

    return trackMountCleanup(state, cleanupWindowSurface);
}

/**
 * Mounts the standalone `Settings -> Stratomicon files` card inside its own isolated Settings iframe.
 * Reads and persists `config.nom` via `context.config` and probes backend capabilities via `createFsAdapter`.
 * @param {HTMLElement} container Host settings container.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {Readonly<StratomiconUiApi>} ui Validated host `context.ui` namespace.
 * @param {string} pluginId Active plugin identifier.
 * @returns {() => void}
 */
export function mountStandaloneSettingsSurface(container, context, ui, pluginId) {
    const documentObject = context.documentObject ?? globalThis.document;
    const viewController = new AbortController();
    const signal = viewController.signal;
    const adapter = createFsAdapter(context);
    const hasHostState = hasHostWorkspaceStateApi(context);
    const localState = {
        capabilities: {
            canChmod: false, canCompress: false, canCopy: false, canDeleteNonNom: false,
            canMoveFolder: false, canOpenExternally: false, canOpenSystemFile: false, canOpenTerminal: false,
            canOpenVaultFile: false, canOpenWith: false,
            canRecents: true, canReveal: false, canTrash: false, canWatch: false, canWrite: false,
            homeLabel: "Vault", homePath: "", mode: "vault", pathSeparator: "/", platform: "linux",
        },
        config: normalizeConfigOptions({}),
        configEpoch: 0,
    };

    const refs = buildSettingsDom(documentObject, ui);
    if (typeof context.shell?.spawnWindow === "function") {
        const launchRow = ui.dom.createElement(documentObject, "div", { className: "sf-settings-row" });
        launchRow.append(
            ui.dom.createElement(documentObject, "span", { textContent: "File explorer window" }),
            ui.components.createButton(documentObject, {
                attrs: { "data-sf-settings-open-files": "true" },
                className: "sf-btn",
                label: "Open Stratomicon files",
                onClick: () => {
                    void Promise.resolve(context.shell.closeSettings?.()).catch(() => {});
                    void Promise.resolve(context.shell.spawnWindow?.(WINDOW_TYPE_ID)).catch(() => {});
                },
                signal,
            })
        );
        refs.root.appendChild(launchRow);
    }
    container.replaceChildren(refs.root);

    const renderNow = () => {
        if (!signal.aborted) {
            renderSettingsState(refs, {
                capabilities: /** @type {import("./fs_adapter.js").ExplorerCapabilities} */ (localState.capabilities),
                config: localState.config,
                hostSessionState: hasHostState ? { enabled: Boolean(context.state?.isEnabled?.()) } : null,
            });
        }
    };
    const logWarning = (eventName, error) => {
        if (typeof context.log?.warn === "function") {
            void context.log.warn(eventName, { reason: String(error?.message ?? error) }).catch(() => {});
        }
    };
    const refreshFromHost = async () => {
        try {
            const caps = await adapter.getCapabilities();
            if (!signal.aborted) {
                localState.capabilities = caps;
            }
        } catch {
            // Keep default vault capability summary on probe failure.
        }
        await loadNormalizedConfigOptions(context.config, /** @type {any} */ (localState), pluginId, signal, logWarning);
        renderNow();
    };
    const updateOption = async (key, value, applyLocal) => {
        localState.configEpoch += 1;
        applyLocal();
        renderNow();
        await persistConfigOption(context.config, key, value, logWarning);
        if (!signal.aborted && typeof context.shell?.emit === "function") {
            try {
                context.shell.emit(`${pluginId}:config-updated`, { key, source: "settings" });
            } catch {
                // Ignore host event broadcast errors when running in isolated test doubles.
            }
        }
    };

    const updateRestoreSessionOption = async (next) => {
        const enabled = Boolean(next);
        localState.configEpoch += 1;
        const writeEpoch = localState.configEpoch;
        localState.config.restoreSession = enabled;
        renderNow();
        await persistConfigOption(context.config, OPTION_RESTORE_SESSION, enabled, logWarning);
        if (signal.aborted || localState.configEpoch !== writeEpoch || localState.config.restoreSession !== enabled) {
            return;
        }
        if (!enabled && !hasHostState) {
            await persistConfigOption(context.config, OPTION_SESSION_LEFT_PATH, null, logWarning);
            if (signal.aborted || localState.configEpoch !== writeEpoch || localState.config.restoreSession) {
                return;
            }
            await persistConfigOption(context.config, OPTION_SESSION_RIGHT_PATH, null, logWarning);
            if (signal.aborted || localState.configEpoch !== writeEpoch || localState.config.restoreSession) {
                return;
            }
            await persistConfigOption(context.config, OPTION_SESSION_SPLIT, false, logWarning);
        }
        if (!signal.aborted && localState.configEpoch === writeEpoch && typeof context.shell?.emit === "function") {
            try {
                context.shell.emit(`${pluginId}:config-updated`, { key: OPTION_RESTORE_SESSION, source: "settings" });
            } catch {
                // Ignore host event broadcast errors when running in isolated test doubles.
            }
        }
    };

    const listenerOptions = { signal };
    refs.sortSelect.addEventListener("change", () => {
        const nextSort = normalizeSortField(refs.sortSelect.value);
        void updateOption(OPTION_SORT_BY, nextSort, () => { localState.config.sortBy = nextSort; });
    }, listenerOptions);
    refs.viewModeSelect.addEventListener("change", () => {
        const nextMode = normalizeViewMode(refs.viewModeSelect.value);
        void updateOption(OPTION_VIEW_MODE, nextMode, () => { localState.config.viewMode = nextMode; });
    }, listenerOptions);
    refs.foldersFirstToggle.button.addEventListener("click", () => {
        const next = refs.foldersFirstToggle.isChecked();
        void updateOption(OPTION_FOLDERS_FIRST, next, () => { localState.config.foldersFirst = next; });
    }, listenerOptions);
    refs.hiddenToggle.button.addEventListener("click", () => {
        const next = refs.hiddenToggle.isChecked();
        void updateOption(OPTION_SHOW_HIDDEN, next, () => { localState.config.showHidden = next; });
    }, listenerOptions);
    refs.startSplitToggle.button.addEventListener("click", () => {
        const next = refs.startSplitToggle.isChecked();
        void updateOption(OPTION_START_SPLIT, next, () => { localState.config.startSplit = next; });
    }, listenerOptions);
    refs.restoreSessionToggle.button.addEventListener("click", () => {
        const next = refs.restoreSessionToggle.isChecked();
        void updateRestoreSessionOption(next);
    }, listenerOptions);
    refs.resetHiddenButton.addEventListener("click", () => {
        void updateOption(OPTION_HIDDEN_PLACES, [], () => { localState.config.hiddenPlaces = []; });
    }, listenerOptions);

    const unsubscribers = [];
    if (typeof context.shell?.on === "function") {
        unsubscribers.push(
            context.shell.on("core:config:changed", (envelope) => {
                if (isRelevantConfigChange(envelope, pluginId)) {
                    void refreshFromHost();
                }
            })
        );
        unsubscribers.push(
            context.shell.on(`${pluginId}:config-updated`, (payload) => {
                const source = /** @type {Record<string, unknown> | null | undefined} */ (payload)?.source;
                if (source !== "settings") {
                    void refreshFromHost();
                }
            })
        );
        unsubscribers.push(context.shell.on("core:plugins:changed", () => void refreshFromHost()));
        unsubscribers.push(context.shell.on("session-state:changed", renderNow));
    }

    renderNow();
    void refreshFromHost();

    return () => {
        viewController.abort();
        for (const disposeEntry of unsubscribers) {
            disposeEntry();
        }
        unsubscribers.length = 0;
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    };
}

/**
 * Re-renders status bar, pane focus ring, Left drawer sidebar + footer, and Right drawer Details Inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderChromeViews(documentObject, state) {
    const ui = state.ui;
    renderStatusBar(state);
    state.panes.left.refs?.root.classList.toggle("sf-pane-focused", state.workspace.focusedPaneId === "left");
    state.panes.right.refs?.root.classList.toggle("sf-pane-focused", state.workspace.focusedPaneId === "right");
    const focusedPaneId = state.workspace.focusedPaneId;
    const activeTab = getActiveTab(state.workspace, focusedPaneId);
    if (state.leftRefs && activeTab) {
        renderLeftSidebar(documentObject, ui, state.leftRefs, {
            activeLocation: activeTab.location,
            capabilities: state.capabilities,
            places: state.places,
        });
    }
    if (state.leftFooterRefs) {
        renderLeftFooterState(documentObject, ui, state.leftFooterRefs, resolvePaneViewMode(state, focusedPaneId));
    }
    if (state.rightInspectorRefs) {
        const focusedSelected = getSelectedEntries(state, focusedPaneId);
        const focusedPaneState = state.panes[focusedPaneId];
        renderDetailsInspector(documentObject, ui, state.rightInspectorRefs.body, {
            capabilities: state.capabilities,
            openWithApps: resolveMatchedOpenWithApps(focusedPaneState, focusedSelected),
            selectedAppId: focusedPaneState.selectedOpenWithAppId,
            selectedEntries: focusedSelected,
            useFileHandling: focusedSelected.length === 1 && usesStratomiconFileHandling(focusedSelected[0], state),
        });
    }
}

/**
 * Renders one mounted explorer pane when its DOM refs and active tab exist.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {ViewportPaneId} paneId Pane identifier.
 * @param {Record<string, unknown>} [globalObject] Optional host global object for virtualizer observers.
 */
export function renderMountedPane(documentObject, state, controller, paneId, globalObject = undefined) {
    const paneState = state.panes[paneId];
    const tab = getActiveTab(state.workspace, paneId);
    if (!paneState.refs || !tab) {
        return;
    }
    const tabState = getExplorerTabState(tab);
    const selectedEntries = getSelectedEntries(state, paneId);
    renderPane(documentObject, state.ui, paneState.refs, {
        canGoBack: controller.canGoBack(paneId),
        canGoForward: controller.canGoForward(paneId),
        canGoUp: controller.canGoUp(paneId),
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        editingAddress: paneState.editingAddress,
        globalObject,
        isFocused: state.workspace.focusedPaneId === paneId,
        isSplit: state.workspace.split,
        location: tab.location,
        openWithApps: resolveMatchedOpenWithApps(paneState, selectedEntries),
        paneId,
        searchOpen: tabState.searchOpen,
        searchQuery: tabState.searchQuery,
        selectedAppId: paneState.selectedOpenWithAppId,
        selectedEntries,
        selectedIds: paneState.selection.selectedIds,
        sortBy: state.config.sortBy,
        sortDirection: state.config.sortDirection,
        truncated: paneState.truncated,
        useFileHandling: selectedEntries.length === 1 && usesStratomiconFileHandling(selectedEntries[0], state),
        viewMode: resolvePaneViewMode(state, paneId),
        visibleRows: paneState.visibleRows,
    });
}

/**
 * Synchronizes selection classes and the inline Columns Inspector for one mounted pane in place.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Pane identifier.
 */
export function syncMountedPaneSelection(documentObject, state, paneId) {
    const paneState = state.panes[paneId];
    if (!paneState.refs) {
        return;
    }
    const selectedEntries = getSelectedEntries(state, paneId);
    syncPaneSelectionDom(documentObject, state.ui, paneState.refs, {
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        openWithApps: resolveMatchedOpenWithApps(paneState, selectedEntries),
        selectedAppId: paneState.selectedOpenWithAppId,
        selectedEntries,
        selectedIds: paneState.selection.selectedIds,
        useFileHandling: selectedEntries.length === 1 && usesStratomiconFileHandling(selectedEntries[0], state),
        viewMode: resolvePaneViewMode(state, paneId),
    });
}

/**
 * Re-renders in-window tab strips for mounted panes and deduplicated `windowShell` header metadata.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 */
export function syncWindowTabsAndHeader(documentObject, state, controller) {
    const leftPane = getPane(state.workspace, "left");
    if (state.panes.left.refs && leftPane) {
        renderPaneTabs(documentObject, state.ui, state.panes.left.refs, {
            activeTabId: leftPane.activeTabId,
            isSplit: state.workspace.split,
            tabs: leftPane.tabs,
        });
    }
    const rightPane = state.workspace.split ? getPane(state.workspace, "right") : null;
    if (state.panes.right.refs && rightPane) {
        renderPaneTabs(documentObject, state.ui, state.panes.right.refs, {
            activeTabId: rightPane.activeTabId,
            isSplit: state.workspace.split,
            tabs: rightPane.tabs,
        });
    }
    syncWindowShellHeader(state, controller);
}

/**
 * Delegates `click` and `contextmenu` place actions on one sidebar place list container.
 * @param {HTMLElement | null | undefined} listElement Sidebar place list element.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {AbortSignal} signal Cleanup abort signal.
 * @param {UiPointerDragController | null} [dragController] Optional drag controller for click suppression.
 */
function bindSidebarPlaceList(listElement, controller, signal, dragController = null) {
    if (!listElement) {
        return;
    }
    listElement.addEventListener(
        "click",
        (event) => {
            if (dragController?.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.navigateToPlace(item.getAttribute("data-sf-place-path") ?? "");
            }
        },
        { signal }
    );
    listElement.addEventListener(
        "contextmenu",
        (event) => {
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.openPlaceContextMenu(item.getAttribute("data-sf-place-path") ?? "", event);
            }
        },
        { signal }
    );
}

/**
 * Wires pointer drag and keyboard resize on the in-window vertical split gutter (`0.2..0.8`).
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   gutter: HTMLElement,
 *   signal: AbortSignal,
 *   splitShell: HTMLElement,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} deps Gutter resize dependencies.
 */
function bindSplitGutterResize(deps) {
    const { controller, documentObject, gutter, signal, splitShell, state } = deps;
    gutter.addEventListener(
        "keydown",
        (event) => {
            if (!state.workspace.split || controller.isInteractionBlocked()) {
                return;
            }
            const key = /** @type {KeyboardEvent} */ (event).key;
            if (key === "ArrowLeft") {
                event.preventDefault?.();
                event.stopPropagation?.();
                controller.setSplitRatio(state.splitRatio - SPLIT_KEYBOARD_STEP);
            } else if (key === "ArrowRight") {
                event.preventDefault?.();
                event.stopPropagation?.();
                controller.setSplitRatio(state.splitRatio + SPLIT_KEYBOARD_STEP);
            } else if (key === "Home") {
                event.preventDefault?.();
                event.stopPropagation?.();
                controller.setSplitRatio(0.2);
            } else if (key === "End") {
                event.preventDefault?.();
                event.stopPropagation?.();
                controller.setSplitRatio(0.8);
            }
        },
        { signal }
    );
    gutter.addEventListener(
        "pointerdown",
        (event) => {
            const pointerEvent = /** @type {PointerEvent} */ (event);
            if (!state.workspace.split || pointerEvent.button !== 0 || controller.isInteractionBlocked()) {
                return;
            }
            pointerEvent.preventDefault?.();
            const rect = state.ui.dom.readBoundingRect(splitShell);
            if (!rect || rect.width <= 0) {
                return;
            }
            const dragAbort = new AbortController();
            const cleanup = () => dragAbort.abort();
            signal.addEventListener("abort", cleanup, { once: true, signal: dragAbort.signal });
            documentObject.addEventListener(
                "pointermove",
                (moveEvent) => {
                    const clientX = /** @type {PointerEvent} */ (moveEvent).clientX;
                    if (Number.isFinite(clientX)) {
                        controller.setSplitRatio((clientX - rect.left) / rect.width);
                    }
                },
                { signal: dragAbort.signal }
            );
            documentObject.addEventListener("pointerup", cleanup, { once: true, signal: dragAbort.signal });
            documentObject.addEventListener("pointercancel", cleanup, { once: true, signal: dragAbort.signal });
        },
        { signal }
    );
}

/**
 * Returns the set of entry paths currently queued for Cut, reusing frozen `EMPTY_STRING_SET` otherwise.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {ReadonlySet<string>}
 */
function buildCutPathsSet(state) {
    if (state.clipboard.mode !== "cut" || state.clipboard.entries.length === 0) {
        return EMPTY_STRING_SET;
    }
    return new Set(state.clipboard.entries.map((entry) => entry.path));
}

/**
 * Builds the root window DOM skeleton containing the split pane host, resize gutter, and bottom status bar.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin CSS scope.
 * @returns {WindowSurfaceRefs}
 */
function buildWindowShellDom(documentObject, ui, scope) {
    const uiDom = ui.dom;
    const root = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-window-root": "true" },
        className: scope.className("window-shell"),
    });
    const splitShell = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-split-shell": "true" },
        className: scope.className("split-shell"),
    });
    const leftSlot = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-slot": "left" },
        className: scope.className("pane-slot"),
    });
    const splitGutter = uiDom.createElement(documentObject, "div", {
        attrs: {
            "aria-label": "Resize split panes",
            "aria-orientation": "vertical",
            "aria-valuemax": "80",
            "aria-valuemin": "20",
            "aria-valuenow": "50",
            "data-sf-split-gutter": "true",
            role: "separator",
            tabindex: "0",
        },
        className: scope.className("split-gutter"),
        hidden: true,
    });
    const rightSlot = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-slot": "right" },
        className: scope.className("pane-slot"),
        hidden: true,
    });
    splitShell.append(leftSlot, splitGutter, rightSlot);

    const statusBar = uiDom.createElement(documentObject, "footer", {
        attrs: { "data-sf-status-bar": "true" },
        className: scope.className("status-bar"),
    });
    const statusSummary = uiDom.createElement(documentObject, "span", {
        attrs: { "data-sf-status-summary": "true" },
        className: "sf-status-text skit-tabular",
    });
    const statusFeedback = uiDom.createElement(documentObject, "span", {
        attrs: { "aria-live": "polite", "data-sf-status-feedback": "true" },
        className: scope.className("status-feedback"),
        hidden: true,
    });
    const statusUndoButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-status-undo": "true" },
        className: scope.className("status-undo-btn"),
        label: "Undo",
        size: "xs",
        variant: "ghost",
    });
    statusUndoButton.hidden = true;
    statusBar.append(statusSummary, statusFeedback, statusUndoButton);
    root.append(splitShell, statusBar);
    return {
        lastHeaderSignature: "",
        leftSlot,
        rightSlot,
        root,
        splitGutter,
        splitShell,
        statusBar,
        statusFeedback,
        statusSummary,
        statusUndoButton,
        syncSplitLayout: () => {},
    };
}

/**
 * Mounts the combined Left drawer view holding the scrollable Folio sidebar (`HOME`, `PINNED`,
 * `DEVICES`, `VIEWS`) and the sticky `.sf-left-footer` (`?`, view-mode cycle, Sort popover).
 * @param {HTMLElement} container Drawer container element.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {UiPointerDragController} dragController Pointer drag controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountCombinedLeftDrawer(container, documentObject, state, controller, dragController, onMounted) {
    const viewController = new AbortController();
    const scope = getExplorerStyleScope(state.ui);
    const wrapper = state.ui.dom.createElement(documentObject, "div", {
        className: scope.className("left-drawer-shell"),
    });
    const leftRefs = buildLeftPanelDom(documentObject, state.ui);
    const footerRefs = buildLeftFooterDom(documentObject, state.ui);
    wrapper.append(leftRefs.root, footerRefs.root);
    container.replaceChildren(wrapper);
    state.leftRefs = leftRefs;
    state.leftFooterRefs = footerRefs;

    bindSidebarPlaceList(leftRefs.placesList, controller, viewController.signal, dragController);
    bindSidebarPlaceList(leftRefs.pinnedList, controller, viewController.signal, dragController);
    bindSidebarPlaceList(leftRefs.devicesList, controller, viewController.signal, dragController);
    leftRefs.pinnedList?.addEventListener(
        "pointerdown",
        (event) => {
            const pointerEvent = /** @type {PointerEvent} */ (event);
            if (controller.isInteractionBlocked() || pointerEvent.button !== 0) {
                return;
            }
            const pinnedButton = /** @type {HTMLElement | null} */ (
                resolveEventElement(pointerEvent.target)?.closest?.("[data-sf-pinned-path]") ?? null
            );
            const pinnedPath = pinnedButton?.getAttribute("data-sf-pinned-path");
            if (!pinnedPath) {
                return;
            }
            dragController.beginDrag(pointerEvent, {
                items: [pinnedPath],
                label: pinnedButton.textContent?.trim() || pinnedPath,
                sourceElement: pinnedButton,
                sourceZone: "sidebar-pins",
            });
        },
        { signal: viewController.signal }
    );
    leftRefs.viewsList.addEventListener(
        "click",
        (event) => {
            if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-view-kind]");
            if (item) {
                controller.actions.navigateToSpecialView(item.getAttribute("data-sf-view-kind"));
            }
        },
        { signal: viewController.signal }
    );

    footerRefs.helpButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openShortcutsModal();
        }
    }, { signal: viewController.signal });
    footerRefs.viewModeButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.cycleViewMode();
        }
    }, { signal: viewController.signal });
    footerRefs.sortButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openSortPopover(footerRefs.sortButton);
        }
    }, { signal: viewController.signal });

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.leftRefs === leftRefs) {
            state.leftRefs = null;
        }
        if (state.leftFooterRefs === footerRefs) {
            state.leftFooterRefs = null;
        }
        if (wrapper.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts the Right drawer Details Inspector surface.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountRightInspectorSurface(container, documentObject, state, controller, onMounted) {
    const viewController = new AbortController();
    const refs = buildRightInspectorDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.rightInspectorRefs = refs;

    refs.body.addEventListener(
        "change",
        (event) => {
            if (controller.isInteractionBlocked()) {
                return;
            }
            const selectElement = /** @type {HTMLSelectElement | null} */ (
                resolveEventElement(event.target)?.closest?.("[data-sf-opens-with]")
            );
            if (selectElement) {
                controller.actions.setInspectorSelectedApp(state.workspace.focusedPaneId, selectElement.value);
            }
        },
        { signal: viewController.signal }
    );
    refs.body.addEventListener(
        "click",
        (event) => {
            if (controller.isInteractionBlocked()) {
                return;
            }
            const openButton = resolveEventElement(event.target)?.closest?.("[data-sf-inspector-open]");
            if (!openButton) {
                return;
            }
            const paneId = state.workspace.focusedPaneId;
            const entry = findVisibleEntry(state.panes[paneId], openButton.getAttribute("data-sf-inspector-open"));
            if (entry) {
                const selectElement = /** @type {HTMLSelectElement | null} */ (
                    refs.body.querySelector("[data-sf-opens-with]")
                );
                const chosenAppId =
                    selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
                        ? selectElement.value
                        : null;
                controller.actions.menuActions.openEntry(paneId, entry, chosenAppId);
            }
        },
        { signal: viewController.signal }
    );

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.rightInspectorRefs === refs) {
            state.rightInspectorRefs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts one explorer pane (`"left"` or `"right"`) into its in-window slot container.
 * @param {{
 *   container: HTMLElement,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, unknown>,
 *   paneId: ViewportPaneId,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} deps Pane mount dependencies.
 * @returns {() => void}
 */
function mountSinglePane(deps) {
    const { container, controller, documentObject, dragController, globalObject, paneId, renderPaneOnly, state } = deps;
    const viewController = new AbortController();
    const refs = buildPaneDom(documentObject, state.ui, paneId);
    container.replaceChildren(refs.root);
    state.panes[paneId].refs = refs;

    bindPaneInteractions({
        controller, documentObject, dragController, globalObject,
        paneId, refs, signal: viewController.signal, state,
    });
    renderPaneOnly(paneId);

    return trackMountCleanup(state, () => {
        viewController.abort();
        disposePaneVirtualizer(refs.contentHost);
        if (state.panes[paneId].refs === refs) {
            state.panes[paneId].refs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Registers Unified Command Palette commands exposed while the Files window is active.
 * @param {ShellPluginApi} shell Host Shell API.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Array<() => void>} disposers Disposer bucket.
 */
function registerExplorerCommands(shell, controller, state, disposers) {
    if (typeof shell?.registerCommand !== "function") {
        return;
    }
    const commands = [
        {
            category: "Files",
            icon: "split-vertical",
            id: "toggle-split",
            run: () => void controller.actions.menuActions.toggleSplit(),
            shortcut: "Ctrl+\\",
            title: "Toggle dual-pane split",
        },
        {
            category: "Files",
            icon: "plus",
            id: "new-tab",
            run: () => void controller.actions.menuActions.newTab(state.workspace.focusedPaneId),
            shortcut: "Ctrl+T",
            title: "New file browser tab",
        },
        {
            category: "Files",
            icon: "folder-plus",
            id: "new-folder",
            run: () => void controller.actions.menuActions.createFolder(state.workspace.focusedPaneId),
            shortcut: "Ctrl+Shift+N",
            title: "New folder",
        },
        {
            category: "Files",
            icon: "file-plus",
            id: "new-file",
            run: () => void controller.actions.menuActions.createFile(state.workspace.focusedPaneId),
            shortcut: "Ctrl+Alt+N",
            title: "New file",
        },
        {
            category: "Files",
            icon: "list",
            id: "cycle-view-mode",
            run: () => controller.actions.cycleViewMode(),
            title: "Cycle view mode",
        },
        {
            category: "Files",
            icon: "eye",
            id: "toggle-hidden",
            run: () => void controller.actions.setShowHidden(!state.config.showHidden),
            shortcut: "Ctrl+H",
            title: "Toggle hidden files",
        },
        {
            category: "Files",
            icon: "help",
            id: "open-shortcuts",
            run: () => controller.actions.openShortcutsModal(),
            shortcut: "?",
            title: "Show file browser shortcuts",
        },
    ];
    for (const command of commands) {
        disposers.push(shell.registerCommand(command));
    }
}

/**
 * Updates the in-window bottom status bar with item/selection counts, feedback text, and inline Undo button.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Current explorer state.
 */
function renderStatusBar(state) {
    const refs = state.windowSurfaceRefs;
    const summaryNode = refs?.statusSummary ?? state.statusNode;
    if (summaryNode) {
        const focusedPaneId = state.workspace.focusedPaneId;
        const paneState = state.panes[focusedPaneId];
        const itemCount = paneState.visibleRows.length;
        const selectedCount = paneState.selection.selectedIds.size;
        const modeTag = state.capabilities.mode === "system" ? "System" : "Vault";
        if (selectedCount === 0) {
            summaryNode.textContent = `Files (${modeTag}): ${itemCount} items`;
        } else {
            const selectedEntries = getSelectedEntries(state, focusedPaneId);
            const summary = computeSelectionByteSummary(selectedEntries);
            summaryNode.textContent =
                summary.fileCount > 0
                    ? `Files (${modeTag}): ${selectedCount} selected (${formatFileSize(summary.totalBytes)}) / ${itemCount} items`
                    : `Files (${modeTag}): ${selectedCount} selected / ${itemCount} items`;
        }
    }
    if (!refs) {
        return;
    }
    if (state.statusMessage && state.statusMessage.text.length > 0) {
        refs.statusFeedback.hidden = false;
        refs.statusFeedback.textContent = state.statusMessage.text;
        refs.statusFeedback.setAttribute("data-sf-tone", state.statusMessage.tone);
    } else {
        refs.statusFeedback.hidden = true;
        refs.statusFeedback.textContent = "";
        refs.statusFeedback.removeAttribute("data-sf-tone");
    }
    refs.statusUndoButton.hidden = typeof state.statusUndoHandler !== "function";
}

/**
 * Returns `paneState.openWithApps` strictly when it matches the single currently selected entry path.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Pane state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @returns {ReadonlyArray<SystemAppInfo>}
 */
function resolveMatchedOpenWithApps(paneState, selectedEntries) {
    if (selectedEntries.length !== 1 || paneState.openWithAppsPath !== selectedEntries[0].path) {
        return [];
    }
    return paneState.openWithApps;
}

/**
 * Synchronizes `windowShell` title, subtitle, badge, and structured header actions with deduplication.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 */
function syncWindowShellHeader(state, controller) {
    const windowShell = state.windowShell;
    const refs = state.windowSurfaceRefs;
    if (!windowShell || !refs) {
        return;
    }
    const activeTab = getActiveTab(state.workspace, state.workspace.focusedPaneId);
    const subtitle = activeTab
        ? activeTab.location.kind === "directory"
            ? getLocationPath(activeTab.location) || state.capabilities.homeLabel
            : activeTab.location.title
        : state.capabilities.homeLabel;
    const badgeText = state.capabilities.mode === "vault" ? "Vault" : null;
    const signature = `${subtitle}|${badgeText ?? ""}|${state.workspace.split}|${state.config.showHidden}`;
    if (refs.lastHeaderSignature === signature) {
        return;
    }
    refs.lastHeaderSignature = signature;
    void Promise.resolve(windowShell.setTitle?.("Stratomicon files")).catch(() => {});
    void Promise.resolve(windowShell.setSubtitle?.(subtitle)).catch(() => {});
    void Promise.resolve(windowShell.setHeaderBadge?.(badgeText, "info")).catch(() => {});
    void Promise.resolve(
        windowShell.setHeaderActions?.([
            {
                icon: "split-vertical",
                id: `${PLUGIN_ID}-split`,
                onClick: () => void controller.actions.menuActions.toggleSplit(),
                pressed: state.workspace.split,
                title: state.workspace.split ? "Close split pane (Ctrl+\\)" : "Split vertically (Ctrl+\\)",
            },
            {
                icon: "plus",
                id: `${PLUGIN_ID}-new-tab`,
                onClick: () => void controller.actions.menuActions.newTab(state.workspace.focusedPaneId),
                title: "New tab (Ctrl+T)",
            },
            {
                icon: "help",
                id: `${PLUGIN_ID}-shortcuts`,
                onClick: () => controller.actions.openShortcutsModal(),
                title: "Keyboard shortcuts (?)",
            },
        ])
    ).catch(() => {});
}

/**
 * Wraps a surface unmount callback so it runs at most once and cleans up automatically on `dispose()`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {() => void} cleanup Surface cleanup callback.
 * @returns {() => void}
 */
function trackMountCleanup(state, cleanup) {
    let executed = false;
    const wrapped = () => {
        if (executed) {
            return;
        }
        executed = true;
        state.mountCleanups.delete(wrapped);
        cleanup();
    };
    state.mountCleanups.add(wrapped);
    return wrapped;
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, any>,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   windowContext: Readonly<WindowMountContext>,
 * }} WindowSurfaceMountDeps
 */

/**
 * @typedef {{
 *   lastHeaderSignature: string,
 *   leftSlot: HTMLElement,
 *   rightSlot: HTMLElement,
 *   root: HTMLElement,
 *   splitGutter: HTMLElement,
 *   splitShell: HTMLElement,
 *   statusBar: HTMLElement,
 *   statusFeedback: HTMLElement,
 *   statusSummary: HTMLElement,
 *   statusUndoButton: HTMLButtonElement,
 *   syncSplitLayout: () => void,
 * }} WindowSurfaceRefs
 */
