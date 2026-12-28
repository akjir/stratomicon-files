// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tile App Shell single-view window surface, opt-in Left/Right drawers, bottom status strip,
 * cross-window drop-target registration, multi-window Command Palette coordination, and
 * standalone Settings section mount for `stratomicon-files`.
 */

import {
    buildLeftFooterDom, buildLeftPanelDom, buildRightInspectorDom, buildSettingsDom,
    renderLeftFooterState, renderLeftSidebar, renderSettingsState,
} from "./file_browser_chrome_view.js";
import { resolveClipboardCapabilities } from "./file_browser_clipboard.js";
import { disposeInspectorThumbnails, renderDetailsInspector } from "./file_browser_inspector_view.js";
import { bindPaneInteractions } from "./file_browser_interactions.js";
import {
    computeSelectionByteSummary, formatFileSize, getExplorerViewState, normalizeConfigOptions,
    normalizeSortField, normalizeViewMode, OPTION_FOLDERS_FIRST, OPTION_HIDDEN_PLACES,
    OPTION_RESTORE_SESSION, OPTION_SESSION_PATH, OPTION_SHOW_HIDDEN, OPTION_SORT_BY,
    OPTION_VIEW_MODE, PLUGIN_ID, resolveWindowShellHeaderMeta, WINDOW_TYPE_ID,
} from "./file_browser_model.js";
import {
    buildPaneDom, disposePaneVirtualizer, renderPane, syncPaneSelectionDom,
} from "./file_browser_pane_view.js";
import { loadNormalizedConfigOptions, persistConfigOption } from "./file_browser_session.js";
import { isRelevantConfigChange } from "./file_browser_shell_events.js";
import { findVisibleEntry, getSelectedEntries, resolvePaneViewMode, usesStratomiconFileHandling } from "./file_browser_state.js";
import { EMPTY_STRING_SET, getExplorerStyleScope, resolveEventElement } from "./file_browser_ui_helpers.js";
import { hasHostWorkspaceStateApi } from "./file_browser_workspace_state.js";
import { createFsAdapter } from "./fs_adapter.js";

const LEFT_DRAWER_VIEW_ID = "files-places";
const RIGHT_DRAWER_VIEW_ID = "files-inspector";

/**
 * Mounts one `files-browser` Tile Window surface (single pane host, bottom status bar, Left Places
 * + footer drawer, Right Details Inspector drawer, cross-window drop target, external OS drop hook,
 * and Command Palette registrations).
 * @param {WindowSurfaceMountDeps} deps Window mount dependencies.
 * @returns {{ cleanup: () => void, reregisterCommands: () => void, runExplorerCommand: (commandId: string) => void }}
 */
export function mountExplorerWindowSurface(deps) {
    const {
        controller, documentObject, dragController, globalObject, pluginId = PLUGIN_ID,
        renderChromeOnly, renderPaneOnly, shell, state, transferDrag = null, windowContext,
    } = deps;
    const { container, windowShell } = windowContext;
    const scope = getExplorerStyleScope(state.ui);
    const windowController = new AbortController();
    const disposers = [];
    /** @type {Array<() => void>} */
    let commandDisposers = [];

    const surfaceRefs = buildWindowShellDom(documentObject, state.ui, scope);
    container.replaceChildren(surfaceRefs.root);
    state.windowSurfaceRefs = surfaceRefs;
    state.windowShell = windowShell;
    state.windowMounted = true;
    state.statusNode = surfaceRefs.statusSummary;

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

    const paneCleanup = mountWindowPane({
        container: surfaceRefs.paneHost,
        controller,
        documentObject,
        dragController,
        globalObject,
        renderPaneOnly,
        state,
        transferDrag,
    });

    const runExplorerCommand = (commandId) => executeExplorerCommand(commandId, controller, state);
    const dispatchCommand = (commandId) =>
        dispatchMultiWindowCommand({ commandId, documentObject, pluginId, runExplorerCommand, shell, state });
    const disposeCommands = () => {
        for (const disposeCommand of commandDisposers) {
            disposeCommand();
        }
        commandDisposers = [];
    };
    const reregisterCommands = () => {
        if (windowController.signal.aborted) {
            return;
        }
        disposeCommands();
        registerExplorerCommands(shell, dispatchCommand, commandDisposers);
    };

    const cleanupWindowSurface = () => {
        windowController.abort();
        state.windowMounted = false;
        disposeCommands();
        paneCleanup();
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
        if (transferDrag && typeof windowShell?.registerDropTarget === "function") {
            disposers.push(transferDrag.registerDropTarget(windowShell));
        }
        if (controller.clipboard && typeof windowShell?.registerClipboardTarget === "function") {
            disposers.push(controller.clipboard.registerWindowClipboardTarget(windowShell));
        }
        if (typeof windowShell?.onExternalFileDrop === "function") {
            disposers.push(
                windowShell.onExternalFileDrop((payload) => controller.actions.handleExternalFileDrop(payload))
            );
        }
        if (typeof windowShell?.onCaptureCloseState === "function") {
            disposers.push(windowShell.onCaptureCloseState(() => controller.captureCloseState()));
        }
        reregisterCommands();
        syncWindowShellHeader(state, controller);
        renderChromeOnly();
    } catch (error) {
        cleanupWindowSurface();
        throw error;
    }

    return {
        cleanup: trackMountCleanup(state, cleanupWindowSurface),
        reregisterCommands,
        runExplorerCommand,
    };
}

/**
 * Mounts the standalone `Settings -> Files` card inside its own isolated Settings iframe.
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
            canChmod: false, canCompress: false, canCopy: false, canCopyFolder: false, canDeleteNonNom: false,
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
                label: "Open Files",
                onClick: () => {
                    void Promise.resolve(context.shell.spawnWindow?.(WINDOW_TYPE_ID))
                        .catch(() => null)
                        .finally(() => {
                            if (!signal.aborted) {
                                void Promise.resolve(context.shell.closeSettings?.()).catch(() => {});
                            }
                        });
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
                clipboardCapabilities: resolveClipboardCapabilities(context),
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
                void Promise.resolve(
                    context.shell.emit(`${pluginId}:config-updated`, { key, source: "settings" })
                ).catch(() => {});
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
            await persistConfigOption(context.config, OPTION_SESSION_PATH, null, logWarning);
        }
        if (!signal.aborted && localState.configEpoch === writeEpoch && typeof context.shell?.emit === "function") {
            try {
                void Promise.resolve(
                    context.shell.emit(`${pluginId}:config-updated`, { key: OPTION_RESTORE_SESSION, source: "settings" })
                ).catch(() => {});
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
 * Re-renders status bar, Left drawer sidebar + footer, and Right drawer Details Inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderChromeViews(documentObject, state) {
    const ui = state.ui;
    renderStatusBar(state);
    if (state.leftRefs) {
        renderLeftSidebar(documentObject, ui, state.leftRefs, {
            activeLocation: state.navigation.location,
            capabilities: state.capabilities,
            places: state.places,
        });
    }
    if (state.leftFooterRefs) {
        renderLeftFooterState(documentObject, ui, state.leftFooterRefs, resolvePaneViewMode(state));
    }
    if (state.rightInspectorRefs) {
        const selected = getSelectedEntries(state);
        const paneState = state.pane;
        renderDetailsInspector(documentObject, ui, state.rightInspectorRefs.body, {
            capabilities: state.capabilities,
            openWithApps: resolveMatchedOpenWithApps(paneState, selected),
            preview: resolveMatchedInspectorPreview(paneState, selected),
            selectedAppId: paneState.selectedOpenWithAppId,
            selectedEntries: selected,
            thumbnailService: state.thumbnailService ?? null,
            useFileHandling: selected.length === 1 && usesStratomiconFileHandling(selected[0], state),
        });
    }
}

/**
 * Renders the mounted explorer pane when its DOM refs exist.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {Record<string, unknown>} [globalObject] Optional host global object for virtualizer observers.
 */
export function renderMountedPane(documentObject, state, controller, globalObject = undefined) {
    const paneState = state.pane;
    if (!paneState.refs) {
        return;
    }
    const viewState = getExplorerViewState(state.navigation);
    renderPane(documentObject, state.ui, paneState.refs, {
        canGoBack: controller.canGoBack(),
        canGoForward: controller.canGoForward(),
        canGoUp: controller.canGoUp(),
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        editingAddress: paneState.editingAddress,
        globalObject,
        location: state.navigation.location,
        searchOpen: viewState.searchOpen,
        searchQuery: viewState.searchQuery,
        selectedIds: paneState.selection.selectedIds,
        sortBy: state.config.sortBy,
        sortDirection: state.config.sortDirection,
        thumbnailService: state.thumbnailService ?? null,
        truncated: paneState.truncated,
        viewMode: resolvePaneViewMode(state),
        visibleRows: paneState.visibleRows,
    });
}

/**
 * Synchronizes selection, cursor, and cut classes in place on the mounted pane.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function syncMountedPaneSelection(state) {
    const paneState = state.pane;
    if (!paneState.refs) {
        return;
    }
    syncPaneSelectionDom(paneState.refs, {
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        selectedIds: paneState.selection.selectedIds,
    });
}

/**
 * Synchronizes `windowShell` title, subtitle, badge, and structured header actions with per-field deduplication.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 */
export function syncWindowShellHeader(state, controller) {
    const windowShell = state.windowShell;
    const refs = state.windowSurfaceRefs;
    if (!windowShell || !refs) {
        return;
    }
    if (!refs.headerActionsBound) {
        refs.headerActionsBound = true;
        void Promise.resolve(
            windowShell.setHeaderActions?.([
                {
                    icon: "plus",
                    id: `${PLUGIN_ID}-new-window`,
                    onClick: () => controller.actions.openNewWindow(),
                    title: "New Files window",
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
    if (!state.initialized) {
        return;
    }
    const { subtitle, title } = resolveWindowShellHeaderMeta(
        state.navigation.location,
        state.capabilities,
        state.places
    );
    const badgeText = state.capabilities.mode === "vault" ? "Vault" : null;
    if (!refs.headerMetaSynced || refs.lastHeaderTitle !== title) {
        refs.lastHeaderTitle = title;
        void Promise.resolve(windowShell.setTitle?.(title)).catch(() => {});
    }
    if (!refs.headerMetaSynced || refs.lastHeaderSubtitle !== subtitle) {
        refs.lastHeaderSubtitle = subtitle;
        void Promise.resolve(windowShell.setSubtitle?.(subtitle)).catch(() => {});
    }
    if (!refs.headerMetaSynced || refs.lastHeaderBadge !== badgeText) {
        refs.lastHeaderBadge = badgeText;
        void Promise.resolve(windowShell.setHeaderBadge?.(badgeText, "info")).catch(() => {});
    }
    refs.headerMetaSynced = true;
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
 * Returns the set of entry paths currently queued for Cut, reusing frozen `EMPTY_STRING_SET` otherwise.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {ReadonlySet<string>}
 */
function buildCutPathsSet(state) {
    if (state.clipboard.mode !== "cut") {
        return EMPTY_STRING_SET;
    }
    if (Array.isArray(state.clipboard.paths) && state.clipboard.paths.length > 0) {
        return new Set(state.clipboard.paths);
    }
    if (state.clipboard.entries.length === 0) {
        return EMPTY_STRING_SET;
    }
    return new Set(state.clipboard.entries.map((entry) => entry.path));
}

/**
 * Builds the root window DOM skeleton containing the single pane host and bottom status bar.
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
    const paneHost = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-host": "true" },
        className: scope.className("pane-host"),
    });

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
    root.append(paneHost, statusBar);
    return {
        headerActionsBound: false,
        headerMetaSynced: false,
        lastHeaderBadge: null,
        lastHeaderSubtitle: null,
        lastHeaderTitle: "",
        paneHost,
        root,
        statusBar,
        statusFeedback,
        statusSummary,
        statusUndoButton,
    };
}

/**
 * Routes a Command Palette command to the currently focused sibling `stratomicon-files` window when applicable.
 * @param {{
 *   commandId: string,
 *   documentObject: Document,
 *   pluginId: string,
 *   runExplorerCommand: (commandId: string) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} args Dispatch inputs.
 */
function dispatchMultiWindowCommand(args) {
    const { commandId, documentObject, pluginId, runExplorerCommand, shell, state } = args;
    if (
        commandId === "new-window" ||
        state.siblingWindowStates.size === 0 ||
        (typeof documentObject?.hasFocus === "function" && documentObject.hasFocus())
    ) {
        runExplorerCommand(commandId);
        return;
    }
    if (typeof shell?.getFocusedWindowId === "function" && typeof shell?.emit === "function") {
        void Promise.resolve(shell.getFocusedWindowId())
            .then((focusedId) => {
                if (typeof focusedId === "string" && focusedId !== state.windowId && state.siblingWindowStates.has(focusedId)) {
                    void Promise.resolve(
                        shell.emit(`${pluginId}:run-command`, { commandId, targetWindowId: focusedId })
                    ).catch(() => {});
                    return;
                }
                runExplorerCommand(commandId);
            })
            .catch(() => runExplorerCommand(commandId));
        return;
    }
    runExplorerCommand(commandId);
}

/**
 * Executes one named Command Palette command against this window's controller.
 * @param {string} commandId Short command identifier.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
function executeExplorerCommand(commandId, controller, state) {
    if (commandId === "new-window") {
        controller.actions.openNewWindow();
    } else if (commandId === "new-folder") {
        void controller.actions.menuActions.createFolder();
    } else if (commandId === "new-file") {
        void controller.actions.menuActions.createFile();
    } else if (commandId === "cycle-view-mode") {
        controller.actions.cycleViewMode();
    } else if (commandId === "toggle-hidden") {
        void controller.actions.setShowHidden(!state.config.showHidden);
    } else if (commandId === "open-shortcuts") {
        controller.actions.openShortcutsModal();
    }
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
                controller.actions.setInspectorSelectedApp(selectElement.value);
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
            const entry = findVisibleEntry(state.pane, openButton.getAttribute("data-sf-inspector-open"));
            if (entry) {
                const selectElement = /** @type {HTMLSelectElement | null} */ (
                    refs.body.querySelector("[data-sf-opens-with]")
                );
                const chosenAppId =
                    selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
                        ? selectElement.value
                        : null;
                controller.actions.menuActions.openEntry(entry, chosenAppId);
            }
        },
        { signal: viewController.signal }
    );

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        disposeInspectorThumbnails(refs.body);
        if (state.rightInspectorRefs === refs) {
            state.rightInspectorRefs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts the single explorer pane into `.sf-pane-host`.
 * @param {{
 *   container: HTMLElement,
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, unknown>,
 *   renderPaneOnly: () => void,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   transferDrag: import("./file_browser_transfer_drag.js").ExplorerTransferDragController | null,
 * }} deps Pane mount dependencies.
 * @returns {() => void}
 */
function mountWindowPane(deps) {
    const { container, controller, documentObject, dragController, globalObject, renderPaneOnly, state, transferDrag } = deps;
    const viewController = new AbortController();
    const refs = buildPaneDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.pane.refs = refs;

    bindPaneInteractions({
        controller, documentObject, dragController, globalObject,
        refs, signal: viewController.signal, state, transferDrag,
    });
    renderPaneOnly();

    return trackMountCleanup(state, () => {
        viewController.abort();
        disposePaneVirtualizer(refs.contentHost);
        if (state.pane.refs === refs) {
            state.pane.refs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Registers Unified Command Palette commands exposed while at least one Files window is active.
 * @param {ShellPluginApi} shell Host Shell API.
 * @param {(commandId: string) => void} dispatchCommand Command dispatcher.
 * @param {Array<() => void>} disposers Disposer bucket.
 */
function registerExplorerCommands(shell, dispatchCommand, disposers) {
    if (typeof shell?.registerCommand !== "function") {
        return;
    }
    const commands = [
        {
            category: "Files",
            icon: "plus",
            id: "new-window",
            run: () => dispatchCommand("new-window"),
            title: "New Files window",
        },
        {
            category: "Files",
            icon: "folder-plus",
            id: "new-folder",
            run: () => dispatchCommand("new-folder"),
            shortcut: "Ctrl+Shift+N",
            title: "New folder",
        },
        {
            category: "Files",
            icon: "file-plus",
            id: "new-file",
            run: () => dispatchCommand("new-file"),
            shortcut: "Ctrl+Alt+N",
            title: "New file",
        },
        {
            category: "Files",
            icon: "list",
            id: "cycle-view-mode",
            run: () => dispatchCommand("cycle-view-mode"),
            title: "Cycle view mode",
        },
        {
            category: "Files",
            icon: "eye",
            id: "toggle-hidden",
            run: () => dispatchCommand("toggle-hidden"),
            shortcut: "Ctrl+H",
            title: "Toggle hidden files",
        },
        {
            category: "Files",
            icon: "help",
            id: "open-shortcuts",
            run: () => dispatchCommand("open-shortcuts"),
            shortcut: "?",
            title: "Show file browser shortcuts",
        },
    ];
    for (const command of commands) {
        try {
            disposers.push(shell.registerCommand(command));
        } catch {
            // Sibling window already owns this command ID; re-claim occurs if that sibling closes.
        }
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
        const paneState = state.pane;
        const itemCount = paneState.visibleRows.length;
        const selectedCount = paneState.selection.selectedIds.size;
        const modeTag = state.capabilities.mode === "system" ? "System" : "Vault";
        if (selectedCount === 0) {
            summaryNode.textContent = `Files (${modeTag}): ${itemCount} items`;
        } else {
            const selectedEntries = getSelectedEntries(state);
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
 * Returns `paneState.inspectorPreview` strictly when it matches the single currently selected entry path.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Pane state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @returns {FilePreview | null}
 */
function resolveMatchedInspectorPreview(paneState, selectedEntries) {
    if (selectedEntries.length !== 1 || paneState.inspectorPreviewPath !== selectedEntries[0].path) {
        return null;
    }
    return paneState.inspectorPreview;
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
 *   pluginId?: string,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   transferDrag?: import("./file_browser_transfer_drag.js").ExplorerTransferDragController | null,
 *   windowContext: Readonly<WindowMountContext>,
 * }} WindowSurfaceMountDeps
 */

/**
 * @typedef {{
 *   headerActionsBound: boolean,
 *   headerMetaSynced: boolean,
 *   lastHeaderBadge: string | null,
 *   lastHeaderSubtitle: string | null,
 *   lastHeaderTitle: string,
 *   paneHost: HTMLElement,
 *   root: HTMLElement,
 *   statusBar: HTMLElement,
 *   statusFeedback: HTMLElement,
 *   statusSummary: HTMLElement,
 *   statusUndoButton: HTMLButtonElement,
 * }} WindowSurfaceRefs
 */
