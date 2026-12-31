// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Reactive Core (`shell.watchVault` + non-vault Core topics), `context.settings.watch`,
 * host clipboard, link, capability re-probe, and sibling FS mutation subscriptions plus
 * vault-transition tracking for `stratomicon-files` (`STRAT-PLUGIN 0.5.0`).
 */

import { DEFAULT_SETTINGS_BUCKET, normalizeConfigOptions } from "../domain/file_browser_config.js";
import {
    buildPluginEventTopic,
    PLUGIN_EVENT_TOPICS,
} from "../domain/file_browser_constants.js";
import { createExplorerLocation, getExplorerViewState } from "../domain/file_browser_model.js";
import { isStrictAbsoluteSystemPath } from "../domain/file_browser_path_security.js";
import {
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    normalizePathCompareKey,
    resolveSystemPathFromVaultRelativePath,
} from "../domain/file_browser_paths.js";
import { bumpEntryMenuEpoch } from "../domain/file_browser_state.js";

const EVENT_PATH_FIELDS = Object.freeze([
    "destinationPath", "folderPath", "newPath", "newRelativePath", "oldPath",
    "oldRelativePath", "path", "relativePath", "sourcePath", "targetDir",
]);
const NO_DEFERRED_RAW_ENTRIES = Symbol("no-deferred-raw-entries");
const PANE_EVENT_REFRESH_DEBOUNCE_MS = 60;
const SUPPLEMENTAL_VAULT_TOPICS = Object.freeze([
    "core:document:created", "core:document:deleted", "core:document:moved", "core:document:updated",
    "core:entity:created", "core:entity:deleted", "core:entity:moved", "core:entity:updated",
    "core:folder:created",
]);
const VAULT_WATCH_DEBOUNCE_MS = 50;

/**
 * Updates tracked vault path and epoch on `state` and reports whether the active vault changed.
 * Same-vault startup `core:vault:opened` deliveries return `false` so restored folders are preserved.
 * @param {{ activeVaultEpoch: number | null, activeVaultPath: string | null }} state Tracked vault identity.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Shell plugin API.
 * @param {unknown} rawPayload Optional `core:vault:opened` event payload.
 * @returns {boolean}
 */
export function resolveVaultTransition(state, shell, rawPayload) {
    const incomingPath = readIncomingVaultPath(rawPayload, shell);
    const incomingEpoch = readIncomingVaultEpoch(rawPayload, shell);
    const pathChanged =
        incomingPath !== null &&
        (state.activeVaultPath === null || incomingPath !== state.activeVaultPath);
    const epochAdvanced =
        incomingEpoch !== null &&
        state.activeVaultEpoch !== null &&
        incomingEpoch > state.activeVaultEpoch;
    if (incomingPath !== null) {
        state.activeVaultPath = incomingPath;
    }
    if (incomingEpoch !== null) {
        state.activeVaultEpoch = incomingEpoch;
    }
    return pathChanged || epochAdvanced;
}

/**
 * Subscribes to `shell.watchVault`, supplemental Core topics, `context.settings.watch`,
 * session-state, clipboard, link, and sibling FS mutation events inside a mounted `files-browser` window.
 * @param {ShellEventDeps} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    const scheduler = createTargetedRefreshScheduler(deps);
    subscribeCoreTopics(deps, scheduler);
    subscribeConfigAndSessionEvents(deps);
    subscribeClipboardEvents(deps);
    subscribeLinkEvents(deps);
    subscribeSiblingFsEvents(deps, scheduler);
}

function areCapabilitiesEqual(left, right) {
    if (!left || !right) {
        return false;
    }
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) {
        return false;
    }
    for (const key of keys) {
        if (left[key] !== right[key]) {
            return false;
        }
    }
    return true;
}

function areStringListsEqual(left, right) {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

function collectEventPathsFromRecord(record, out) {
    if (!record || typeof record !== "object") {
        return;
    }
    for (const field of EVENT_PATH_FIELDS) {
        const value = record[field];
        if (typeof value === "string") {
            out.push(value);
        }
    }
    for (const arrayField of ["changedPaths", "paths"]) {
        const list = record[arrayField];
        if (Array.isArray(list)) {
            for (const entry of list) {
                if (typeof entry === "string") {
                    out.push(entry);
                }
            }
        }
    }
}

function createTargetedRefreshScheduler(deps) {
    const { controller, lifecycleSignal, renderChromeOnly, state } = deps;
    let pendingIncludePlaces = false;
    let pendingRefreshPane = false;
    const isActive = () =>
        typeof controller.isActiveOwner === "function" ? controller.isActiveOwner() : true;
    const clearScheduledTimer = () => {
        if (state.refreshTimerId !== null) {
            clearTimeout(state.refreshTimerId);
            state.refreshTimerId = null;
        }
        pendingIncludePlaces = false;
        pendingRefreshPane = false;
    };
    const runRefreshNow = (includePlaces) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (!isActive()) {
            state.dirtyWhileInactive = true;
            return;
        }
        const effectiveIncludePlaces =
            Boolean(includePlaces) || (state.refreshTimerId !== null && pendingIncludePlaces);
        clearScheduledTimer();
        if (typeof controller.refreshAllPanes !== "function") {
            controller.scheduleRefresh();
            return;
        }
        void controller.refreshAllPanes(effectiveIncludePlaces ? undefined : { includePlaces: false });
    };
    const runPlacesOnlyNow = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (!isActive()) {
            state.dirtyWhileInactive = true;
            return;
        }
        if (state.refreshTimerId !== null && pendingRefreshPane) {
            runRefreshNow(true);
            return;
        }
        clearScheduledTimer();
        if (typeof controller.refreshPlaces !== "function") {
            runRefreshNow(true);
            return;
        }
        void controller.refreshPlaces().then(() => {
            if (!lifecycleSignal.aborted) {
                renderChromeOnly();
            }
        });
    };
    const schedule = (includePlaces, refreshPane = true) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (!isActive()) {
            state.dirtyWhileInactive = true;
            return;
        }
        if (refreshPane && typeof controller.refreshAllPanes !== "function") {
            controller.scheduleRefresh();
            return;
        }
        if (state.refreshTimerId === null) {
            pendingIncludePlaces = Boolean(includePlaces);
            pendingRefreshPane = Boolean(refreshPane);
        } else {
            if (includePlaces) {
                pendingIncludePlaces = true;
            }
            if (refreshPane) {
                pendingRefreshPane = true;
            }
            return;
        }
        state.refreshTimerId = setTimeout(() => {
            state.refreshTimerId = null;
            const shouldRefreshPane = pendingRefreshPane;
            const shouldRefreshPlaces = pendingIncludePlaces;
            pendingRefreshPane = false;
            pendingIncludePlaces = false;
            if (shouldRefreshPane) {
                runRefreshNow(shouldRefreshPlaces);
            } else if (shouldRefreshPlaces) {
                runPlacesOnlyNow();
            }
        }, PANE_EVENT_REFRESH_DEBOUNCE_MS);
    };
    return { runPlacesOnlyNow, runRefreshNow, schedule };
}

function doesPathAffectWindow(state, candidatePath, treatAsTargetDir) {
    const location = state.navigation.location;
    if (location.kind === "recents") {
        return true;
    }
    if (location.kind !== "directory") {
        return false;
    }
    const mode = state.capabilities.mode;
    const separator = state.capabilities.pathSeparator;
    const activeDir = getLocationPath(location);
    const activeDirKey = normalizePathCompareKey(activeDir, mode);
    const viewState = getExplorerViewState(state.navigation);
    const hasActiveSearch = viewState.searchQuery.trim().length > 0;
    const candidateKey = normalizePathCompareKey(candidatePath, mode);

    if (treatAsTargetDir) {
        if (
            candidateKey === activeDirKey ||
            isSameOrDescendantPath(candidatePath, activeDir, mode, separator)
        ) {
            return true;
        }
        if (hasActiveSearch && isSameOrDescendantPath(activeDir, candidatePath, mode, separator)) {
            return true;
        }
        for (const expandedDir of viewState.expandedDirs) {
            if (
                normalizePathCompareKey(expandedDir, mode) === candidateKey ||
                isSameOrDescendantPath(candidatePath, expandedDir, mode, separator)
            ) {
                return true;
            }
        }
        return false;
    }

    const parentPath = getParentPath(candidatePath, mode);
    const parentKey = parentPath !== null ? normalizePathCompareKey(parentPath, mode) : null;
    if (
        candidateKey === activeDirKey ||
        parentKey === activeDirKey ||
        isSameOrDescendantPath(candidatePath, activeDir, mode, separator) ||
        (hasActiveSearch && isSameOrDescendantPath(activeDir, candidatePath, mode, separator))
    ) {
        return true;
    }
    for (const expandedDir of viewState.expandedDirs) {
        const expandedKey = normalizePathCompareKey(expandedDir, mode);
        if (
            candidateKey === expandedKey ||
            parentKey === expandedKey ||
            isSameOrDescendantPath(candidatePath, expandedDir, mode, separator)
        ) {
            return true;
        }
    }
    return false;
}

function extractEnvelopePaths(rawEnvelope) {
    /** @type {Array<string>} */
    const paths = [];
    if (!rawEnvelope || typeof rawEnvelope !== "object") {
        return paths;
    }
    const record = /** @type {Record<string, unknown>} */ (rawEnvelope);
    collectEventPathsFromRecord(record, paths);
    if (record.event && typeof record.event === "object") {
        collectEventPathsFromRecord(/** @type {Record<string, unknown>} */ (record.event), paths);
    }
    return paths;
}

function extractPayloadAffectedDirs(payload) {
    if (!payload || typeof payload !== "object") {
        return null;
    }
    /** @type {Array<string>} */
    const dirs = [];
    if (Array.isArray(payload.affectedDirs)) {
        for (const item of payload.affectedDirs) {
            if (typeof item === "string") {
                dirs.push(item);
            }
        }
    }
    if (dirs.length === 0 && typeof payload.targetDir === "string") {
        dirs.push(payload.targetDir);
    }
    return dirs.length > 0 ? dirs : null;
}

function invalidateAdapterCache(controller) {
    const adapter = /** @type {{ invalidateCache?: () => void } | null | undefined} */ (controller?.adapter);
    adapter?.invalidateCache?.();
}

function isDesktopWindowInsideVault(state) {
    if (state.capabilities.mode !== "system") {
        return true;
    }
    if (!isStrictAbsoluteSystemPath(state.activeVaultPath)) {
        return false;
    }
    const location = state.navigation.location;
    if (location.kind === "recents") {
        return true;
    }
    if (location.kind !== "directory") {
        return false;
    }
    const vaultPath = state.activeVaultPath;
    const separator = state.capabilities.pathSeparator;
    const activeDir = getLocationPath(location);
    if (isSameOrDescendantPath(vaultPath, activeDir, "system", separator)) {
        return true;
    }
    for (const expandedDir of getExplorerViewState(state.navigation).expandedDirs) {
        if (isSameOrDescendantPath(vaultPath, expandedDir, "system", separator)) {
            return true;
        }
    }
    return false;
}

function mayAffectPlacesForPaths(paths, mode) {
    for (const pathValue of paths) {
        if (mode === "vault") {
            if (pathValue === "" || getParentPath(pathValue, "vault") === "") {
                return true;
            }
        } else if (getParentPath(pathValue, "system") === null) {
            return true;
        }
    }
    return false;
}

function readIncomingVaultEpoch(rawPayload, shell) {
    if (rawPayload && typeof rawPayload === "object") {
        const record = /** @type {Record<string, any>} */ (rawPayload);
        if (typeof record.vaultEpoch === "number" && Number.isFinite(record.vaultEpoch)) {
            return record.vaultEpoch;
        }
    }
    if (typeof shell?.getVaultEpoch === "function") {
        const epoch = shell.getVaultEpoch();
        if (typeof epoch === "number" && Number.isFinite(epoch)) {
            return epoch;
        }
    }
    return null;
}

function readIncomingVaultPath(rawPayload, shell) {
    if (rawPayload && typeof rawPayload === "object") {
        const record = /** @type {Record<string, any>} */ (rawPayload);
        const direct = typeof record.vaultPath === "string" && record.vaultPath.length > 0 ? record.vaultPath : null;
        if (direct !== null) {
            return direct;
        }
        const nested =
            typeof record.event?.vaultPath === "string" && record.event.vaultPath.length > 0
                ? record.event.vaultPath
                : null;
        if (nested !== null) {
            return nested;
        }
    }
    const maybeSnapshot = shell?.getVaultSnapshot?.();
    if (maybeSnapshot && typeof maybeSnapshot === "object" && !("then" in maybeSnapshot)) {
        const snapshotPath = /** @type {VaultSnapshot} */ (maybeSnapshot).vaultPath;
        if (typeof snapshotPath === "string" && snapshotPath.length > 0) {
            return snapshotPath;
        }
    }
    return null;
}

function resolveVaultPathsForActiveMode(rawPaths, state) {
    /** @type {Array<string>} */
    const resolved = [];
    const mode = state.capabilities.mode;
    const separator = state.capabilities.pathSeparator;
    for (const rawPath of rawPaths) {
        if (mode === "vault") {
            resolved.push(rawPath);
            continue;
        }
        if (isStrictAbsoluteSystemPath(rawPath)) {
            resolved.push(rawPath);
            continue;
        }
        const mapped = resolveSystemPathFromVaultRelativePath(rawPath, state.activeVaultPath, separator);
        if (mapped !== null) {
            resolved.push(mapped);
        }
    }
    return resolved;
}

function subscribeClipboardEvents(deps) {
    const { controller, disposers, lifecycleSignal, shell } = deps;
    if (!controller?.clipboard) {
        return;
    }
    disposers.push(
        shell.on("clipboard:changed", (info) => {
            if (!lifecycleSignal.aborted) {
                controller.clipboard.handleClipboardChanged(info);
            }
        })
    );
    disposers.push(
        shell.on("clipboard:consumed", (event) => {
            if (!lifecycleSignal.aborted) {
                controller.clipboard.handleClipboardConsumed(event);
            }
        })
    );
    if (typeof shell?.clipboard?.onCutStateChange === "function") {
        disposers.push(
            shell.clipboard.onCutStateChange((cutState) => {
                if (!lifecycleSignal.aborted) {
                    controller.clipboard.handleCutStateChanged(cutState);
                }
            })
        );
    }
    controller.clipboard.syncFromHostCutState();
}

function subscribeConfigAndSessionEvents(deps) {
    const { controller, disposers, lifecycleSignal, renderChromeOnly, settings = null, shell, state } = deps;
    const applyConfigTransition = (previousConfig) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        const nextConfig = state.config;
        if (!state.hasHostSessionState) {
            if (!nextConfig.restoreSession && state.sessionSaveTimerId !== null) {
                clearTimeout(state.sessionSaveTimerId);
                state.sessionSaveTimerId = null;
            } else if (!previousConfig.restoreSession && nextConfig.restoreSession) {
                controller.markSessionStateDirty();
            }
        }
        const showHiddenChanged = previousConfig.showHidden !== nextConfig.showHidden;
        const sortOrViewChanged =
            previousConfig.foldersFirst !== nextConfig.foldersFirst ||
            previousConfig.sortBy !== nextConfig.sortBy ||
            previousConfig.sortDirection !== nextConfig.sortDirection ||
            previousConfig.viewMode !== nextConfig.viewMode;
        const needsExpandedTreeLoad =
            previousConfig.viewMode !== nextConfig.viewMode &&
            getExplorerViewState(state.navigation).viewMode === null &&
            nextConfig.viewMode === "list" &&
            state.navigation.location.kind === "directory" &&
            getExplorerViewState(state.navigation).expandedDirs.size > 0 &&
            state.pane.expandedChildren.size === 0;
        const placesChanged =
            !areStringListsEqual(previousConfig.pinnedPaths, nextConfig.pinnedPaths) ||
            !areStringListsEqual(previousConfig.hiddenPlaces, nextConfig.hiddenPlaces);
        const sessionChanged =
            previousConfig.restoreSession !== nextConfig.restoreSession ||
            previousConfig.sessionPath !== nextConfig.sessionPath;

        if (showHiddenChanged || needsExpandedTreeLoad) {
            if (!controller.isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            void controller.refreshAllPanes(placesChanged ? undefined : { includePlaces: false });
            return;
        }
        if (placesChanged) {
            if (!controller.isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            const reprojected =
                typeof controller.reprojectPlaces === "function" ? Boolean(controller.reprojectPlaces()) : false;
            if (sortOrViewChanged) {
                controller.rebuildAllRows?.();
                controller.syncAllViews();
            } else if (reprojected) {
                renderChromeOnly();
            }
            if (!reprojected && typeof controller.refreshPlaces === "function") {
                void controller.refreshPlaces({ useCachedRaw: true }).then(() => {
                    if (!lifecycleSignal.aborted) {
                        renderChromeOnly();
                    }
                });
            }
            return;
        }
        if (sortOrViewChanged) {
            if (!controller.isActiveOwner()) {
                state.dirtyWhileInactive = true;
                return;
            }
            if (typeof controller.rebuildAllRows === "function") {
                controller.rebuildAllRows();
                controller.syncAllViews();
            } else {
                void controller.refreshAllPanes({ includePlaces: false });
            }
            return;
        }
        if (sessionChanged) {
            renderChromeOnly();
        }
    };

    let deferredConfigReload = false;
    /** @type {unknown} */
    let deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;

    const applyRawEntries = (rawEntries) => {
        const previousConfig = state.config;
        state.configEpoch += 1;
        state.config = normalizeConfigOptions(rawEntries);
        applyConfigTransition(previousConfig);
    };

    const applyLoadedConfig = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (state.pendingConfigWrites > 0) {
            deferredConfigReload = true;
            deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
            return;
        }
        deferredConfigReload = false;
        deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
        const previousConfig = state.config;
        void controller.loadConfigOptions().then(() => {
            applyConfigTransition(previousConfig);
        });
    };

    if (typeof controller.setOnConfigWritesSettled === "function") {
        controller.setOnConfigWritesSettled(() => {
            if (!deferredConfigReload || lifecycleSignal.aborted || state.pendingConfigWrites !== 0) {
                return;
            }
            const capturedRawEntries = deferredRawEntries;
            deferredConfigReload = false;
            deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
            if (capturedRawEntries !== NO_DEFERRED_RAW_ENTRIES) {
                applyRawEntries(capturedRawEntries);
                return;
            }
            applyLoadedConfig();
        });
        disposers.push(() => controller.setOnConfigWritesSettled?.(null));
    }
    if (typeof settings?.watch === "function") {
        disposers.push(
            settings.watch(
                (rawEntries) => {
                    if (lifecycleSignal.aborted) {
                        return;
                    }
                    const hasValidEntries =
                        Boolean(rawEntries) && typeof rawEntries === "object" && !Array.isArray(rawEntries);
                    if (state.pendingConfigWrites > 0) {
                        deferredConfigReload = true;
                        deferredRawEntries = hasValidEntries ? rawEntries : NO_DEFERRED_RAW_ENTRIES;
                        return;
                    }
                    deferredConfigReload = false;
                    deferredRawEntries = NO_DEFERRED_RAW_ENTRIES;
                    if (hasValidEntries) {
                        applyRawEntries(rawEntries);
                        return;
                    }
                    applyLoadedConfig();
                },
                { bucket: DEFAULT_SETTINGS_BUCKET, view: DEFAULT_SETTINGS_BUCKET }
            )
        );
    }
    disposers.push(
        shell.on("session-state:changed", () => {
            if (!lifecycleSignal.aborted) {
                renderChromeOnly();
            }
        })
    );
}

function subscribeCoreTopics(deps, scheduler) {
    const { controller, disposers, lifecycleSignal, renderChromeOnly, shell, state } = deps;
    let vaultTransitionEpoch = 0;
    let vaultClosedSinceLastOpen = false;
    let capabilitiesProbeEpoch = 0;

    const handleVaultClosed = () => {
        vaultTransitionEpoch += 1;
        vaultClosedSinceLastOpen = true;
        state.activeVaultPath = null;
        state.activeVaultEpoch = null;
        if (state.capabilities.mode !== "vault") {
            bumpEntryMenuEpoch(state);
            controller.clipboard?.clearCutState?.();
            renderChromeOnly();
            return;
        }
        controller.resetForVaultChange({ clearPlaces: true, resetToRoot: true });
        controller.syncAllViews();
    };

    const handleVaultOpened = (rawPayload) => {
        vaultTransitionEpoch += 1;
        const transitionEpoch = vaultTransitionEpoch;
        const previousVaultPath = state.activeVaultPath;
        const reopenedAfterClose = vaultClosedSinceLastOpen;
        vaultClosedSinceLastOpen = false;
        const syncPath = readIncomingVaultPath(rawPayload, shell);
        const vaultChanged = resolveVaultTransition(state, shell, rawPayload) || reopenedAfterClose;
        if (vaultChanged && syncPath === null) {
            state.activeVaultPath = null;
        }
        const applyVaultChangedReload = () => {
            if (state.capabilities.mode === "vault") {
                controller.resetForVaultChange({ clearPlaces: false, resetToRoot: true });
                controller.syncAllViews();
            } else {
                bumpEntryMenuEpoch(state);
                controller.clipboard?.clearCutState?.();
                renderChromeOnly();
            }
            void controller.loadConfigOptions().then(() => {
                if (!lifecycleSignal.aborted && transitionEpoch === vaultTransitionEpoch) {
                    controller.scheduleRefresh();
                }
            });
        };
        if (syncPath === null && typeof shell?.getVaultSnapshot === "function") {
            void Promise.resolve(shell.getVaultSnapshot())
                .then((snapshot) => {
                    if (lifecycleSignal.aborted || transitionEpoch !== vaultTransitionEpoch) {
                        return;
                    }
                    const resolvedPath =
                        typeof snapshot?.vaultPath === "string" && snapshot.vaultPath.length > 0
                            ? snapshot.vaultPath
                            : null;
                    state.activeVaultPath = resolvedPath;
                    renderChromeOnly();
                    if (!vaultChanged && resolvedPath !== null && resolvedPath !== previousVaultPath) {
                        applyVaultChangedReload();
                    }
                })
                .catch(() => {});
        }
        if (vaultChanged) {
            applyVaultChangedReload();
            return;
        }
        controller.scheduleRefresh();
    };

    const handlePluginsChanged = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (typeof controller.adapter?.getCapabilities !== "function") {
            controller.scheduleRefresh();
            return;
        }
        const probeEpoch = ++capabilitiesProbeEpoch;
        const startHistoryEpoch = state.historyEpoch;
        void Promise.resolve(controller.adapter.getCapabilities())
            .then((nextCapabilities) => {
                if (
                    lifecycleSignal.aborted ||
                    probeEpoch !== capabilitiesProbeEpoch ||
                    state.historyEpoch !== startHistoryEpoch ||
                    !nextCapabilities
                ) {
                    return;
                }
                if (areCapabilitiesEqual(state.capabilities, nextCapabilities)) {
                    return;
                }
                const modeChanged = state.capabilities.mode !== nextCapabilities.mode;
                state.capabilities = nextCapabilities;
                if (modeChanged) {
                    state.navigation.defaultLocation = createExplorerLocation(
                        {
                            kind: "directory",
                            path: nextCapabilities.homePath,
                            title: nextCapabilities.homeLabel,
                            tooltip: nextCapabilities.homePath || nextCapabilities.homeLabel,
                        },
                        nextCapabilities.homeLabel
                    );
                    controller.resetForVaultChange({ clearPlaces: true, resetToRoot: true });
                }
                controller.syncAllViews();
                controller.scheduleRefresh();
            })
            .catch(() => {});
    };

    if (typeof shell?.watchVault === "function") {
        disposers.push(
            shell.watchVault({ debounceMs: VAULT_WATCH_DEBOUNCE_MS, signal: lifecycleSignal }, (batch) => {
                if (lifecycleSignal.aborted || !batch) {
                    return;
                }
                invalidateAdapterCache(controller);
                if (batch.kind === "vault_closed") {
                    handleVaultClosed();
                    return;
                }
                if (batch.kind === "vault_opened") {
                    const firstEvent =
                        Array.isArray(batch.events) && batch.events.length > 0
                            ? batch.events[0]
                            : { vaultEpoch: batch.vaultEpoch };
                    handleVaultOpened(firstEvent);
                    return;
                }
                if (state.capabilities.mode === "system" && !isDesktopWindowInsideVault(state)) {
                    return;
                }
                if (batch.kind === "delta") {
                    /** @type {Array<string>} */
                    const rawPaths = [];
                    if (Array.isArray(batch.changedPaths)) {
                        for (const item of batch.changedPaths) {
                            if (typeof item === "string") {
                                rawPaths.push(item);
                            }
                        }
                    }
                    if (Array.isArray(batch.events)) {
                        for (const event of batch.events) {
                            rawPaths.push(...extractEnvelopePaths(event));
                        }
                    }
                    if (rawPaths.length > 0) {
                        const resolved = resolveVaultPathsForActiveMode(rawPaths, state);
                        if (resolved.length === 0) {
                            scheduler.runRefreshNow(true);
                            return;
                        }
                        const relevant = resolved.some((candidate) => doesPathAffectWindow(state, candidate, false));
                        const affectsPlaces = mayAffectPlacesForPaths(resolved, state.capabilities.mode);
                        if (relevant) {
                            scheduler.runRefreshNow(affectsPlaces);
                        } else if (affectsPlaces) {
                            scheduler.runPlacesOnlyNow();
                        }
                        return;
                    }
                    scheduler.runRefreshNow(true);
                    return;
                }
                scheduler.runRefreshNow(true);
            })
        );
    }

    disposers.push(
        shell.on("core:fs:changed", (envelope) => {
            if (!lifecycleSignal.aborted) {
                invalidateAdapterCache(controller);
                controller.handleFsChangedEvent(envelope);
            }
        })
    );
    disposers.push(shell.on("core:plugins:changed", handlePluginsChanged));

    for (const topic of SUPPLEMENTAL_VAULT_TOPICS) {
        disposers.push(
            shell.on(topic, (envelope) => {
                if (lifecycleSignal.aborted) {
                    return;
                }
                invalidateAdapterCache(controller);
                if (state.capabilities.mode === "system" && !isDesktopWindowInsideVault(state)) {
                    return;
                }
                const rawPaths = extractEnvelopePaths(envelope);
                if (rawPaths.length > 0) {
                    const resolved = resolveVaultPathsForActiveMode(rawPaths, state);
                    if (resolved.length === 0) {
                        scheduler.schedule(topic === "core:folder:created", true);
                        return;
                    }
                    const relevant = resolved.some((candidate) => doesPathAffectWindow(state, candidate, false));
                    const affectsPlaces =
                        topic === "core:folder:created" && mayAffectPlacesForPaths(resolved, state.capabilities.mode);
                    if (relevant) {
                        scheduler.schedule(affectsPlaces, true);
                    } else if (affectsPlaces) {
                        scheduler.schedule(true, false);
                    }
                    return;
                }
                scheduler.schedule(topic === "core:folder:created", true);
            })
        );
    }
}

function subscribeLinkEvents(deps) {
    const { controller, disposers, lifecycleSignal, shell } = deps;
    if (typeof controller?.openLocalPathLink !== "function") {
        return;
    }
    disposers.push(
        shell.on("shell:open-link", (payload) => {
            if (!lifecycleSignal.aborted) {
                void controller.openLocalPathLink(payload);
            }
        })
    );
}

function subscribeSiblingFsEvents(deps, scheduler) {
    const { controller, disposers, lifecycleSignal, pluginId, shell, state } = deps;
    disposers.push(
        shell.on(buildPluginEventTopic(pluginId, PLUGIN_EVENT_TOPICS.FS_MUTATED), (rawPayload) => {
            if (lifecycleSignal.aborted) {
                return;
            }
            const payload = /** @type {Record<string, unknown> | null | undefined} */ (rawPayload);
            if (state.windowId !== null && payload?.sourceWindowId === state.windowId) {
                return;
            }
            invalidateAdapterCache(controller);
            const affectedDirs = extractPayloadAffectedDirs(payload);
            if (affectedDirs !== null) {
                const affectsTrash =
                    payload?.affectsTrash === true && state.navigation.location.kind === "trash";
                const relevant =
                    affectsTrash || affectedDirs.some((dir) => doesPathAffectWindow(state, dir, true));
                const affectsPlaces =
                    payload?.affectsPlaces === true ||
                    affectedDirs.some((dir) =>
                        state.capabilities.mode === "vault"
                            ? dir.length === 0
                            : getParentPath(dir, "system") === null
                    );
                if (relevant) {
                    scheduler.schedule(affectsPlaces, true);
                } else if (affectsPlaces) {
                    scheduler.schedule(true, false);
                }
                return;
            }
            scheduler.schedule(true, true);
        })
    );
}

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   lifecycleSignal: AbortSignal,
 *   pluginId: string,
 *   renderChromeOnly: () => void,
 *   settings?: PluginSettingsApi | null,
 *   shell: ShellPluginApi,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} ShellEventDeps
 */
