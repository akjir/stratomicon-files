// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Multi-window Command Palette ownership, deterministic lexicographical owner election,
 * live open-window reconciliation via `shell.getOpenWindows()`, and guarded cross-window
 * command dispatch for `stratomicon-files`.
 */

const EXPLORER_COMMAND_SPECS = Object.freeze([
    Object.freeze({
        category: "Files",
        icon: "plus",
        id: "new-window",
        title: "New Files window",
    }),
    Object.freeze({
        category: "Files",
        icon: "folder-plus",
        id: "new-folder",
        shortcut: "Ctrl+Shift+N",
        title: "New folder",
    }),
    Object.freeze({
        category: "Files",
        icon: "file-plus",
        id: "new-file",
        shortcut: "Ctrl+Alt+N",
        title: "New file",
    }),
    Object.freeze({
        category: "Files",
        icon: "list",
        id: "cycle-view-mode",
        title: "Cycle view mode",
    }),
    Object.freeze({
        category: "Files",
        icon: "eye",
        id: "toggle-hidden",
        shortcut: "Ctrl+H",
        title: "Toggle hidden files",
    }),
    Object.freeze({
        category: "Files",
        icon: "help",
        id: "open-shortcuts",
        shortcut: "?",
        title: "Show file browser shortcuts",
    }),
]);

/**
 * Creates a multi-window Command Palette ownership and dispatch coordinator for one mounted
 * `files-browser` window. Retains already-owned commands across sibling closes without teardown,
 * reconciles dead siblings via `shell.getOpenWindows()`, and elects the lexicographically smallest
 * surviving window when ownership is unclaimed.
 * @param {ExplorerCommandManagerDeps} deps Command manager dependencies.
 * @returns {ExplorerCommandManager}
 */
export function createExplorerCommandManager(deps) {
    const {
        controller,
        documentObject,
        globalObject,
        pluginId,
        shell,
        signal,
        state,
    } = deps;
    /** @type {Map<string, () => void>} */
    const ownedDisposers = new Map();
    /** @type {Set<string>} */
    const recentlyClosedIds = new Set();
    let reconcileEpoch = 0;

    const runExplorerCommand = (commandId) => executeExplorerCommand(commandId, controller, state);

    /**
     * Reconciles live open plugin windows via `shell.getOpenWindows()`, prunes dead IDs from
     * `state.siblingWindowStates`, and claims Command Palette ownership when elected.
     * @param {{ closedWindowId?: string | null } | null} [options] Optional close hint.
     * @returns {Promise<Set<string>>}
     */
    const reconcileOpenWindows = async (options = null) => {
        if (signal.aborted || !state.windowMounted) {
            return new Set();
        }
        const closedWindowId = normalizeWindowId(options?.closedWindowId);
        if (closedWindowId !== null) {
            recordRecentlyClosedId(recentlyClosedIds, closedWindowId);
        }
        const epoch = ++reconcileEpoch;
        const openWindows = await fetchOpenWindows(shell);
        if (signal.aborted || !state.windowMounted) {
            return new Set();
        }
        const hostPluginIds = extractHostPluginWindowIds(openWindows, pluginId);
        pruneAbsentClosedIds(recentlyClosedIds, hostPluginIds);
        if (epoch !== reconcileEpoch) {
            return buildLiveWindowIdSet(state, hostPluginIds, recentlyClosedIds);
        }
        const { liveIds, prunedCount } = reconcileLiveWindowIds(
            state,
            hostPluginIds,
            recentlyClosedIds
        );
        if (prunedCount > 0 && state.hasHostSessionState) {
            controller.markSessionStateDirty();
        }
        syncCommandOwnership(liveIds, hostPluginIds);
        return liveIds;
    };

    const registerMissingCommands = () => {
        if (signal.aborted || !state.windowMounted || typeof shell?.registerCommand !== "function") {
            return;
        }
        for (const spec of EXPLORER_COMMAND_SPECS) {
            if (ownedDisposers.has(spec.id)) {
                continue;
            }
            try {
                const disposeCommand = shell.registerCommand({
                    ...spec,
                    run: () =>
                        dispatchMultiWindowCommand({
                            commandId: spec.id,
                            pluginId,
                            reconcileOpenWindows,
                            runExplorerCommand,
                            shell,
                            signal,
                            state,
                        }),
                });
                if (typeof disposeCommand === "function") {
                    ownedDisposers.set(spec.id, disposeCommand);
                }
            } catch {
                // Sibling window already owns this command ID; re-claim occurs if that sibling closes.
            }
        }
    };

    const syncCommandOwnership = (liveIds, hostPluginIds) => {
        if (signal.aborted || !state.windowMounted) {
            return;
        }
        if (ownedDisposers.size >= EXPLORER_COMMAND_SPECS.length) {
            return;
        }
        const firstLiveHostId = resolveOldestLiveHostWindowId(hostPluginIds, recentlyClosedIds);
        const isOwner =
            firstLiveHostId !== null
                ? firstLiveHostId === normalizeWindowId(state.windowId)
                : electCommandOwner(state.windowId, liveIds);
        if (isOwner) {
            registerMissingCommands();
        }
    };

    const dispose = () => {
        reconcileEpoch += 1;
        recentlyClosedIds.clear();
        for (const disposeCommand of ownedDisposers.values()) {
            try {
                disposeCommand();
            } catch {
                // Ignore individual command disposal failures during teardown.
            }
        }
        ownedDisposers.clear();
    };

    const start = () => {
        if (signal.aborted || !state.windowMounted) {
            return;
        }
        if (typeof documentObject?.addEventListener === "function") {
            documentObject.addEventListener(
                "visibilitychange",
                () => {
                    if (documentObject.visibilityState !== "hidden") {
                        void reconcileOpenWindows();
                    }
                },
                { signal }
            );
        }
        const windowTarget = /** @type {{ addEventListener?: Function } | undefined} */ (globalObject);
        if (typeof windowTarget?.addEventListener === "function") {
            windowTarget.addEventListener("focus", () => {
                void reconcileOpenWindows();
            }, { signal });
        }
        if (typeof shell?.getOpenWindows === "function") {
            void reconcileOpenWindows();
            return;
        }
        syncCommandOwnership(buildLiveWindowIdSet(state, null, recentlyClosedIds), null);
    };

    return {
        dispose,
        onSiblingWindowClosed: (closedWindowId = null) => {
            void reconcileOpenWindows({ closedWindowId });
        },
        reconcile: () => reconcileOpenWindows(),
        runExplorerCommand,
        start,
    };
}

/**
 * Routes a Command Palette command to the currently focused sibling `stratomicon-files` window,
 * preferring `shell.getFocusedWindowId()`, verifying targets against `state.siblingWindowStates`
 * or `shell.getOpenWindows()`, and guarding async callbacks against unmount/abort.
 * @param {MultiWindowCommandDispatchArgs} args Dispatch inputs.
 */
export function dispatchMultiWindowCommand(args) {
    const {
        commandId,
        pluginId,
        reconcileOpenWindows,
        runExplorerCommand,
        shell,
        signal,
        state,
    } = args;
    if (signal.aborted || !state.windowMounted) {
        return;
    }
    if (commandId === "new-window") {
        void reconcileOpenWindows?.();
        runExplorerCommand(commandId);
        return;
    }
    if (typeof shell?.getFocusedWindowId !== "function" || typeof shell?.emit !== "function") {
        void reconcileOpenWindows?.();
        runExplorerCommand(commandId);
        return;
    }
    void Promise.resolve()
        .then(() => shell.getFocusedWindowId?.())
        .then(async (focusedId) => {
            if (signal.aborted || !state.windowMounted) {
                return;
            }
            const liveIds =
                typeof reconcileOpenWindows === "function"
                    ? await reconcileOpenWindows()
                    : buildLiveWindowIdSet(
                          state,
                          extractHostPluginWindowIds(await fetchOpenWindows(shell), pluginId),
                          null
                      );
            if (signal.aborted || !state.windowMounted) {
                return;
            }
            const targetId = normalizeWindowId(focusedId);
            if (
                targetId !== null &&
                targetId !== state.windowId &&
                (state.siblingWindowStates.has(targetId) || liveIds.has(targetId))
            ) {
                void Promise.resolve(
                    shell.emit(`${pluginId}:run-command`, { commandId, targetWindowId: targetId })
                ).catch(() => {});
                return;
            }
            runExplorerCommand(commandId);
        })
        .catch(() => {
            if (signal.aborted || !state.windowMounted) {
                return;
            }
            runExplorerCommand(commandId);
        });
}

/**
 * Returns true when `ownWindowId` is the deterministic lexicographical Command Palette owner
 * among `liveWindowIds` (or when `ownWindowId` is unset in a single-window test harness).
 * @param {string | null | undefined} ownWindowId Current window identifier.
 * @param {Iterable<string>} liveWindowIds Active plugin window identifiers.
 * @returns {boolean}
 */
export function electCommandOwner(ownWindowId, liveWindowIds) {
    const normalizedOwn = normalizeWindowId(ownWindowId);
    if (normalizedOwn === null) {
        return true;
    }
    for (const candidate of liveWindowIds) {
        if (typeof candidate === "string" && candidate.length > 0 && candidate < normalizedOwn) {
            return false;
        }
    }
    return true;
}

/**
 * Executes one named Command Palette command against this window's controller.
 * @param {string} commandId Short command identifier.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function executeExplorerCommand(commandId, controller, state) {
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
 * Builds the active plugin window ID set from `hostPluginIds` when available or `state.siblingWindowStates`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Array<string> | null} hostPluginIds Ordered plugin window IDs from `shell.getOpenWindows()` or `null`.
 * @param {Set<string> | null} excludedIds Recently closed window IDs to exclude.
 * @returns {Set<string>}
 */
function buildLiveWindowIdSet(state, hostPluginIds, excludedIds) {
    /** @type {Set<string>} */
    const liveIds = new Set();
    if (Array.isArray(hostPluginIds)) {
        for (const candidateId of hostPluginIds) {
            if (!excludedIds?.has(candidateId)) {
                liveIds.add(candidateId);
            }
        }
    } else {
        for (const siblingId of state.siblingWindowStates.keys()) {
            const candidateId = normalizeWindowId(siblingId);
            if (candidateId !== null && !excludedIds?.has(candidateId)) {
                liveIds.add(candidateId);
            }
        }
    }
    const ownId = normalizeWindowId(state.windowId);
    if (ownId !== null && state.windowMounted && !excludedIds?.has(ownId)) {
        liveIds.add(ownId);
    }
    return liveIds;
}

/**
 * Extracts ordered plugin window IDs matching `pluginId` from `shell.getOpenWindows()`.
 * @param {ReadonlyArray<Readonly<ShellOpenWindowInfo>> | null} openWindows Host open-window list or `null`.
 * @param {string} pluginId Active plugin identifier.
 * @returns {Array<string> | null}
 */
function extractHostPluginWindowIds(openWindows, pluginId) {
    if (!Array.isArray(openWindows)) {
        return null;
    }
    /** @type {Array<string>} */
    const ids = [];
    for (const entry of openWindows) {
        const candidateId = normalizeWindowId(entry?.windowId);
        const matchesPlugin =
            entry?.pluginId === undefined || entry?.pluginId === null || entry.pluginId === pluginId;
        if (candidateId !== null && matchesPlugin) {
            ids.push(candidateId);
        }
    }
    return ids;
}

/**
 * Fetches open windows from `shell.getOpenWindows()`, returning `null` when unavailable or rejected.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Host Shell API.
 * @returns {Promise<ReadonlyArray<Readonly<ShellOpenWindowInfo>> | null>}
 */
async function fetchOpenWindows(shell) {
    if (typeof shell?.getOpenWindows !== "function") {
        return null;
    }
    try {
        const result = await Promise.resolve(shell.getOpenWindows());
        return Array.isArray(result) ? result : null;
    } catch {
        return null;
    }
}

/**
 * Normalizes a non-empty string window identifier or returns `null`.
 * @param {unknown} rawId Candidate window ID.
 * @returns {string | null}
 */
function normalizeWindowId(rawId) {
    return typeof rawId === "string" && rawId.length > 0 ? rawId : null;
}

/**
 * Drops tracked closing window IDs once the host no longer reports them in `openWindows`.
 * @param {Set<string>} recentlyClosedIds Tracked closing window IDs.
 * @param {Array<string> | null} hostPluginIds Ordered plugin window IDs or `null`.
 */
function pruneAbsentClosedIds(recentlyClosedIds, hostPluginIds) {
    if (!Array.isArray(hostPluginIds) || recentlyClosedIds.size === 0) {
        return;
    }
    const hostSet = new Set(hostPluginIds);
    for (const closedId of [...recentlyClosedIds]) {
        if (!hostSet.has(closedId)) {
            recentlyClosedIds.delete(closedId);
        }
    }
}

/**
 * Reconciles `state.siblingWindowStates` against `hostPluginIds`, pruning dead window IDs.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {Array<string> | null} hostPluginIds Ordered plugin window IDs or `null`.
 * @param {Set<string>} excludedIds Recently closed window IDs to exclude.
 * @returns {{ liveIds: Set<string>, prunedCount: number }}
 */
function reconcileLiveWindowIds(state, hostPluginIds, excludedIds) {
    const liveIds = buildLiveWindowIdSet(state, hostPluginIds, excludedIds);
    let prunedCount = 0;
    if (Array.isArray(hostPluginIds)) {
        for (const siblingId of [...state.siblingWindowStates.keys()]) {
            if (!liveIds.has(siblingId)) {
                state.siblingWindowStates.delete(siblingId);
                prunedCount += 1;
            }
        }
    } else if (excludedIds.size > 0) {
        for (const closedId of excludedIds) {
            if (state.siblingWindowStates.delete(closedId)) {
                prunedCount += 1;
            }
        }
    }
    return { liveIds, prunedCount };
}

/**
 * Tracks a closing window ID inside a bounded exclusion set (`<= 64` entries).
 * @param {Set<string>} recentlyClosedIds Exclusion set.
 * @param {string} closedWindowId Closing window ID.
 */
function recordRecentlyClosedId(recentlyClosedIds, closedWindowId) {
    if (recentlyClosedIds.has(closedWindowId)) {
        return;
    }
    if (recentlyClosedIds.size >= 64) {
        const oldest = recentlyClosedIds.values().next().value;
        if (typeof oldest === "string") {
            recentlyClosedIds.delete(oldest);
        }
    }
    recentlyClosedIds.add(closedWindowId);
}

/**
 * Returns the first non-excluded plugin window ID from `hostPluginIds` (oldest surviving window), or `null`.
 * @param {Array<string> | null} hostPluginIds Ordered plugin window IDs or `null`.
 * @param {Set<string>} excludedIds Recently closed window IDs to skip.
 * @returns {string | null}
 */
function resolveOldestLiveHostWindowId(hostPluginIds, excludedIds) {
    if (!Array.isArray(hostPluginIds)) {
        return null;
    }
    for (const candidateId of hostPluginIds) {
        if (!excludedIds.has(candidateId)) {
            return candidateId;
        }
    }
    return null;
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   pluginId: string,
 *   shell: ShellPluginApi,
 *   signal: AbortSignal,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} ExplorerCommandManagerDeps
 */

/**
 * @typedef {{
 *   dispose: () => void,
 *   onSiblingWindowClosed: (closedWindowId?: string | null) => void,
 *   reconcile: () => Promise<Set<string>>,
 *   runExplorerCommand: (commandId: string) => void,
 *   start: () => void,
 * }} ExplorerCommandManager
 */

/**
 * @typedef {{
 *   commandId: string,
 *   pluginId: string,
 *   reconcileOpenWindows?: () => Promise<Set<string>>,
 *   runExplorerCommand: (commandId: string) => void,
 *   shell: ShellPluginApi,
 *   signal: AbortSignal,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} MultiWindowCommandDispatchArgs
 */
