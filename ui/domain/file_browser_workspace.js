// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Single-window navigation history, per-history-entry focus state, and JSON snapshot
 * serialization/hydration (with legacy v1 split-workspace migration) for `stratomicon-files`.
 */

import { DEFAULT_MAX_HISTORY, FORBIDDEN_KEYS } from "./file_browser_constants.js";

const DEFAULT_TITLE = "Files";
/** @type {WeakMap<UiWindowNavigationState, ResolvedNavigationOptions>} */
const NAVIGATION_OPTIONS = new WeakMap();

/**
 * Returns true when `navigation` has at least one prior history entry.
 * @param {UiWindowNavigationState | null | undefined} navigation Window navigation state.
 * @returns {boolean}
 */
export function canGoBack(navigation) {
    return Boolean(navigation && Array.isArray(navigation.history) && navigation.historyIndex > 0);
}

/**
 * Returns true when `navigation` has at least one forward history entry.
 * @param {UiWindowNavigationState | null | undefined} navigation Window navigation state.
 * @returns {boolean}
 */
export function canGoForward(navigation) {
    return Boolean(
        navigation &&
            Array.isArray(navigation.history) &&
            navigation.historyIndex < navigation.history.length - 1
    );
}

/**
 * Creates a fresh single-window navigation state initialized at `initialLocation`.
 * @param {UiWorkspaceLocationInput} initialLocation Initial directory or special view location.
 * @param {UiWindowNavigationOptions | null} [rawOptions] Optional navigation configuration.
 * @returns {UiWindowNavigationState}
 */
export function createWindowNavigation(initialLocation, rawOptions = null) {
    const options = normalizeNavigationOptions(rawOptions);
    const defaultLocation = normalizeLocation(
        initialLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    const cloned = cloneLocation(defaultLocation, options.cloneLocationData);
    /** @type {UiWindowNavigationState} */
    const navigation = {
        defaultLocation,
        history: [cloneLocation(cloned, options.cloneLocationData)],
        historyIndex: 0,
        historyStates: [null],
        location: cloned,
        state: options.createViewState(cloned),
    };
    NAVIGATION_OPTIONS.set(navigation, options);
    return navigation;
}

/**
 * Reads the remembered focused entry path from the active window history state.
 * @param {UiWindowNavigationState} navigation Window navigation state.
 * @returns {string | null}
 */
export function getFocusPath(navigation) {
    const stored = getHistoryState(navigation);
    return typeof stored === "string" && stored.length > 0 ? stored : null;
}

/**
 * Reads the opaque per-history-entry state stored at the current history index.
 * @param {UiWindowNavigationState | null | undefined} navigation Window navigation state.
 * @returns {unknown}
 */
export function getHistoryState(navigation) {
    if (!navigation || !Array.isArray(navigation.historyStates)) {
        return null;
    }
    return navigation.historyStates[navigation.historyIndex] ?? null;
}

/**
 * Steps one entry backward in `navigation` history.
 * @param {UiWindowNavigationState} navigation Mutable navigation state.
 * @returns {boolean}
 */
export function goBack(navigation) {
    return stepNavigationHistory(navigation, -1, "back");
}

/**
 * Steps one entry forward in `navigation` history.
 * @param {UiWindowNavigationState} navigation Mutable navigation state.
 * @returns {boolean}
 */
export function goForward(navigation) {
    return stepNavigationHistory(navigation, 1, "forward");
}

/**
 * Validates and hydrates a serialized single-window navigation snapshot (or migrates a legacy
 * `version: 1` split-workspace snapshot by extracting its active left tab).
 * @param {unknown} rawSnapshot Raw persisted navigation or legacy workspace snapshot.
 * @param {UiWorkspaceLocationInput} defaultLocation Fallback default location.
 * @param {(UiWindowNavigationOptions & {
 *   hydrateViewState?: (rawState: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 *   reconcileLocation?: (location: UiWorkspaceLocation) => UiWorkspaceLocation | null,
 * }) | null} [rawOptions] Hydration options.
 * @returns {UiWindowNavigationState | null}
 */
export function hydrateWindowNavigation(rawSnapshot, defaultLocation, rawOptions = null) {
    const candidateRecord = extractSerializedWindowRecord(rawSnapshot);
    if (!candidateRecord) {
        return null;
    }
    const options = normalizeNavigationOptions(rawOptions);
    const hydrateViewState =
        typeof rawOptions?.hydrateViewState === "function" ? rawOptions.hydrateViewState : null;
    const reconcileLocation =
        typeof rawOptions?.reconcileLocation === "function" ? rawOptions.reconcileLocation : null;
    const normalizedDefault = normalizeLocation(
        defaultLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    const activeCandidate = reconcileSingleLocation(candidateRecord.location, options, reconcileLocation);
    if (!activeCandidate) {
        return null;
    }
    const rawHistory = Array.isArray(candidateRecord.history)
        ? candidateRecord.history
        : [candidateRecord.location];
    const rawIndex =
        typeof candidateRecord.historyIndex === "number" && Number.isInteger(candidateRecord.historyIndex)
            ? candidateRecord.historyIndex
            : rawHistory.length - 1;
    const historyResult = reconcileHistory(rawHistory, rawIndex, activeCandidate, options, reconcileLocation);
    const rawState = isPlainObject(candidateRecord.state) ? cloneSafeRecord(candidateRecord.state) : {};
    const viewState = hydrateViewState
        ? hydrateViewState(rawState, historyResult.location)
        : options.createViewState(historyResult.location);
    /** @type {UiWindowNavigationState} */
    const navigation = {
        defaultLocation: normalizedDefault,
        history: historyResult.history,
        historyIndex: historyResult.historyIndex,
        historyStates: new Array(historyResult.history.length).fill(null),
        location: historyResult.location,
        state: viewState,
    };
    NAVIGATION_OPTIONS.set(navigation, options);
    return navigation;
}

/**
 * Navigates `navigation` to `nextLocation`, pushing or replacing history.
 * @param {UiWindowNavigationState} navigation Mutable navigation state.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 * @param {{ replaceHistory?: boolean }} [navOptions] Navigation flags.
 * @returns {UiWindowNavigationState}
 */
export function navigateLocation(navigation, nextLocation, navOptions = {}) {
    const options = resolveNavigationOptions(navigation);
    const normalized = normalizeLocation(nextLocation, options.defaultTitle, options.cloneLocationData);
    if (navOptions.replaceHistory) {
        if (!Array.isArray(navigation.historyStates) || navigation.historyStates.length !== navigation.history.length) {
            navigation.historyStates = new Array(navigation.history.length).fill(null);
        }
        navigation.location = cloneLocation(normalized, options.cloneLocationData);
        navigation.history[navigation.historyIndex] = cloneLocation(normalized, options.cloneLocationData);
        navigation.historyStates[navigation.historyIndex] = null;
        navigation.historyIndex = collapseAdjacentHistoryDuplicates(
            navigation.history,
            navigation.historyStates,
            navigation.historyIndex,
            options.isSameLocation
        );
        options.onNavigate?.(navigation, navigation.location, "navigate");
        return navigation;
    }
    if (options.isSameLocation(navigation.location, normalized)) {
        navigation.location = cloneLocation(normalized, options.cloneLocationData);
        navigation.history[navigation.historyIndex] = cloneLocation(normalized, options.cloneLocationData);
        return navigation;
    }
    const retainedHistory = navigation.history.slice(0, navigation.historyIndex + 1);
    const retainedStates = navigation.historyStates.slice(0, navigation.historyIndex + 1);
    retainedHistory.push(cloneLocation(normalized, options.cloneLocationData));
    retainedStates.push(null);
    while (retainedHistory.length > options.maxHistoryEntries) {
        retainedHistory.shift();
        retainedStates.shift();
    }
    navigation.history = retainedHistory;
    navigation.historyStates = retainedStates;
    navigation.historyIndex = retainedHistory.length - 1;
    navigation.location = cloneLocation(normalized, options.cloneLocationData);
    options.onNavigate?.(navigation, navigation.location, "navigate");
    return navigation;
}

/**
 * Resets `navigation` to a single history entry at `fallbackLocation` (or `defaultLocation`).
 * @param {UiWindowNavigationState} navigation Mutable navigation state.
 * @param {UiWorkspaceLocationInput} [fallbackLocation] Replacement location.
 * @returns {UiWindowNavigationState}
 */
export function resetWindowNavigation(navigation, fallbackLocation = undefined) {
    const options = resolveNavigationOptions(navigation);
    const targetLocation = normalizeLocation(
        fallbackLocation ?? navigation.defaultLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    navigation.location = cloneLocation(targetLocation, options.cloneLocationData);
    navigation.history = [cloneLocation(targetLocation, options.cloneLocationData)];
    navigation.historyIndex = 0;
    navigation.historyStates = [null];
    options.onNavigate?.(navigation, navigation.location, "reset");
    return navigation;
}

/**
 * Serializes `navigation` into a clean JSON-safe `version: 1` snapshot.
 * @param {UiWindowNavigationState} navigation Window navigation state.
 * @param {{
 *   serializeLocationData?: (data: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 *   serializeViewState?: (state: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 * } | null} [serializeOptions] Optional serializers for location data and view state.
 * @returns {UiSerializedWindowNavigation}
 */
export function serializeWindowNavigation(navigation, serializeOptions = null) {
    const serializeLocationData =
        typeof serializeOptions?.serializeLocationData === "function"
            ? serializeOptions.serializeLocationData
            : null;
    const serializeViewState =
        typeof serializeOptions?.serializeViewState === "function"
            ? serializeOptions.serializeViewState
            : null;
    const serializedLocation = serializeLocation(navigation.location, serializeLocationData);
    const rawHistory = Array.isArray(navigation.history) && navigation.history.length > 0
        ? navigation.history
        : [navigation.location];
    const clampedIndex = Math.max(0, Math.min(rawHistory.length - 1, Math.trunc(navigation.historyIndex)));
    const serializedState = serializeViewState
        ? cloneSafeRecord(serializeViewState(navigation.state, navigation.location))
        : isPlainObject(navigation.state)
          ? cloneSafeRecord(navigation.state)
          : {};
    return {
        history: rawHistory.map((item) => serializeLocation(item, serializeLocationData)),
        historyIndex: clampedIndex,
        location: serializedLocation,
        state: serializedState,
        version: 1,
    };
}

/**
 * Stores the focused entry path in the active window history state.
 * @param {UiWindowNavigationState} navigation Mutable window navigation state.
 * @param {string | null} focusPath Focused item path to remember, or `null` to clear.
 */
export function setFocusPath(navigation, focusPath) {
    setHistoryState(
        navigation,
        typeof focusPath === "string" && focusPath.length > 0 ? focusPath : null
    );
}

/**
 * Stores opaque per-history-entry state at the active history slot.
 * @param {UiWindowNavigationState | null | undefined} navigation Mutable navigation state.
 * @param {unknown} nextState Value to associate with the current history index.
 */
export function setHistoryState(navigation, nextState) {
    if (!navigation) {
        return;
    }
    if (!Array.isArray(navigation.historyStates)) {
        navigation.historyStates = new Array(navigation.history.length).fill(null);
    }
    navigation.historyStates[navigation.historyIndex] = nextState;
}

/**
 * Clones a normalized `UiWorkspaceLocation` without aliasing `data`.
 * @param {UiWorkspaceLocation} location Source location.
 * @param {(data: Record<string, unknown>) => Record<string, unknown>} cloneData Location data cloner.
 * @returns {UiWorkspaceLocation}
 */
function cloneLocation(location, cloneData) {
    return {
        data: location.data ? cloneData(location.data) : null,
        icon: location.icon,
        key: location.key,
        kind: location.kind,
        title: location.title,
        tooltip: location.tooltip,
    };
}

/**
 * Shallow-clones a plain record while rejecting prototype-polluting keys.
 * @param {Record<string, unknown>} source Source record.
 * @returns {Record<string, unknown>}
 */
function cloneSafeRecord(source) {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const [key, value] of Object.entries(source)) {
        if (!FORBIDDEN_KEYS.has(key)) {
            result[key] = value;
        }
    }
    return result;
}

/**
 * Collapses adjacent duplicate history entries immediately before and after `activeIndex`,
 * keeping an optional parallel `historyStates` array synchronized and returning the adjusted index.
 * @param {Array<UiWorkspaceLocation>} history Mutable history stack.
 * @param {Array<unknown> | null} historyStates Optional parallel per-entry state stack.
 * @param {number} activeIndex Index of the active location just written.
 * @param {(first: UiWorkspaceLocation, second: UiWorkspaceLocation) => boolean} isSameLocation Equality predicate.
 * @returns {number}
 */
function collapseAdjacentHistoryDuplicates(history, historyStates, activeIndex, isSameLocation) {
    let index = activeIndex;
    if (index + 1 < history.length && isSameLocation(history[index], history[index + 1])) {
        history.splice(index + 1, 1);
        historyStates?.splice(index + 1, 1);
    }
    if (index > 0 && isSameLocation(history[index - 1], history[index])) {
        history.splice(index - 1, 1);
        historyStates?.splice(index - 1, 1);
        index -= 1;
    }
    return index;
}

/**
 * Extracts a single-window record from a legacy v1 pane's active tab, or returns `null` when invalid.
 * @param {unknown} pane Legacy v1 serialized pane object.
 * @returns {Record<string, any> | null}
 */
function extractSerializedTabRecord(pane) {
    if (!isPlainObject(pane) || !Array.isArray(pane.tabs) || pane.tabs.length === 0) {
        return null;
    }
    const rawIndex = Number.isInteger(pane.activeTabIndex) ? pane.activeTabIndex : 0;
    const clamped = Math.max(0, Math.min(pane.tabs.length - 1, rawIndex));
    const activeTab = pane.tabs[clamped];
    if (!isPlainObject(activeTab)) {
        return null;
    }
    if (isPlainObject(activeTab.location)) {
        return activeTab;
    }
    if (Array.isArray(activeTab.history) && activeTab.history.length > 0) {
        const historyIdx = Number.isInteger(activeTab.historyIndex)
            ? Math.max(0, Math.min(activeTab.history.length - 1, activeTab.historyIndex))
            : activeTab.history.length - 1;
        const inferredLocation = activeTab.history[historyIdx];
        if (isPlainObject(inferredLocation)) {
            return { ...activeTab, location: inferredLocation };
        }
    }
    return null;
}

/**
 * Extracts a single-window record from either a current navigation snapshot or a legacy v1 split snapshot.
 * @param {unknown} rawSnapshot Raw serialized payload.
 * @returns {Record<string, any> | null}
 */
function extractSerializedWindowRecord(rawSnapshot) {
    if (!isPlainObject(rawSnapshot)) {
        return null;
    }
    if (isPlainObject(rawSnapshot.location)) {
        return rawSnapshot;
    }
    if (rawSnapshot.version === 1 && isPlainObject(rawSnapshot.panes)) {
        const preferredPane =
            rawSnapshot.focusedPaneId === "right" && isPlainObject(rawSnapshot.panes.right)
                ? rawSnapshot.panes.right
                : rawSnapshot.panes.left;
        const fallbackPane =
            preferredPane === rawSnapshot.panes.right
                ? rawSnapshot.panes.left
                : rawSnapshot.panes.right;
        return extractSerializedTabRecord(preferredPane) ?? extractSerializedTabRecord(fallbackPane);
    }
    return null;
}

/**
 * Returns true when `value` is a non-null, non-array object.
 * @param {unknown} value Candidate value.
 * @returns {value is Record<string, any>}
 */
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalizes a raw `UiWorkspaceLocationInput` into a monomorphic `UiWorkspaceLocation`.
 * @param {UiWorkspaceLocationInput | Record<string, any>} rawLocation Raw location input.
 * @param {string} defaultTitle Fallback title when omitted.
 * @param {(data: Record<string, unknown>) => Record<string, unknown>} cloneData Data cloner.
 * @returns {UiWorkspaceLocation}
 */
function normalizeLocation(rawLocation, defaultTitle, cloneData) {
    const kind =
        typeof rawLocation?.kind === "string" && rawLocation.kind.length > 0
            ? rawLocation.kind
            : "directory";
    const key = typeof rawLocation?.key === "string" ? rawLocation.key : "";
    const title =
        typeof rawLocation?.title === "string" && rawLocation.title.length > 0
            ? rawLocation.title
            : defaultTitle;
    const tooltip = typeof rawLocation?.tooltip === "string" ? rawLocation.tooltip : title;
    const icon =
        typeof rawLocation?.icon === "string" && rawLocation.icon.length > 0
            ? rawLocation.icon
            : null;
    const data = isPlainObject(rawLocation?.data) ? cloneData(rawLocation.data) : null;
    return { data, icon, key, kind, title, tooltip };
}

/**
 * Normalizes caller options into complete defaults for a navigation instance.
 * @param {UiWindowNavigationOptions | null | undefined} rawOptions Optional caller config.
 * @returns {ResolvedNavigationOptions}
 */
function normalizeNavigationOptions(rawOptions) {
    const cloneLocationData =
        typeof rawOptions?.cloneLocationData === "function"
            ? rawOptions.cloneLocationData
            : cloneSafeRecord;
    const createViewState =
        typeof rawOptions?.createViewState === "function"
            ? rawOptions.createViewState
            : () => ({});
    const isSameLocation =
        typeof rawOptions?.isSameLocation === "function"
            ? rawOptions.isSameLocation
            : (first, second) => first.kind === second.kind && first.key === second.key;
    const maxHistoryEntries =
        typeof rawOptions?.maxHistoryEntries === "number" &&
        Number.isInteger(rawOptions.maxHistoryEntries) &&
        rawOptions.maxHistoryEntries > 0
            ? rawOptions.maxHistoryEntries
            : DEFAULT_MAX_HISTORY;
    const defaultTitle =
        typeof rawOptions?.defaultTitle === "string" && rawOptions.defaultTitle.length > 0
            ? rawOptions.defaultTitle
            : DEFAULT_TITLE;
    const onNavigate =
        typeof rawOptions?.onNavigate === "function" ? rawOptions.onNavigate : null;
    return {
        cloneLocationData,
        createViewState,
        defaultTitle,
        isSameLocation,
        maxHistoryEntries,
        onNavigate,
    };
}

/**
 * Reconciles a serialized history stack, preserving the tail/active window when oversized,
 * deduplicating adjacent matches, and clamping `historyIndex`.
 * @param {Array<unknown>} rawHistory Raw serialized history array.
 * @param {number} rawIndex Serialized active history index.
 * @param {UiWorkspaceLocation} activeLocation Reconciled active location.
 * @param {ResolvedNavigationOptions} options Navigation options.
 * @param {((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null} reconcileLocation Optional reconciler.
 * @returns {{ history: Array<UiWorkspaceLocation>, historyIndex: number, location: UiWorkspaceLocation }}
 */
function reconcileHistory(rawHistory, rawIndex, activeLocation, options, reconcileLocation) {
    if (rawHistory.length === 0) {
        return {
            history: [cloneLocation(activeLocation, options.cloneLocationData)],
            historyIndex: 0,
            location: cloneLocation(activeLocation, options.cloneLocationData),
        };
    }
    const clampedRawIndex = Math.max(0, Math.min(rawHistory.length - 1, rawIndex));
    const windowStart =
        rawHistory.length > options.maxHistoryEntries
            ? Math.min(clampedRawIndex, rawHistory.length - options.maxHistoryEntries)
            : 0;
    const windowLength = Math.min(rawHistory.length - windowStart, options.maxHistoryEntries);
    const adjustedRawIndex = clampedRawIndex - windowStart;

    /** @type {Array<UiWorkspaceLocation>} */
    const history = [];
    let resolvedIndex = -1;
    for (let offset = 0; offset < windowLength; offset += 1) {
        const reconciled = reconcileSingleLocation(rawHistory[windowStart + offset], options, reconcileLocation);
        if (!reconciled) {
            continue;
        }
        const previous = history[history.length - 1];
        if (!previous || !options.isSameLocation(previous, reconciled)) {
            history.push(reconciled);
        }
        if (offset <= adjustedRawIndex) {
            resolvedIndex = history.length - 1;
        }
    }
    if (history.length === 0) {
        return {
            history: [cloneLocation(activeLocation, options.cloneLocationData)],
            historyIndex: 0,
            location: cloneLocation(activeLocation, options.cloneLocationData),
        };
    }
    let clampedIndex = Math.max(0, Math.min(history.length - 1, resolvedIndex < 0 ? 0 : resolvedIndex));
    if (!options.isSameLocation(history[clampedIndex], activeLocation)) {
        history[clampedIndex] = cloneLocation(activeLocation, options.cloneLocationData);
    }
    clampedIndex = collapseAdjacentHistoryDuplicates(history, null, clampedIndex, options.isSameLocation);
    return {
        history,
        historyIndex: clampedIndex,
        location: cloneLocation(history[clampedIndex], options.cloneLocationData),
    };
}

/**
 * Normalizes and optionally reconciles one serialized location candidate.
 * @param {unknown} rawLocation Serialized location candidate.
 * @param {ResolvedNavigationOptions} options Navigation options.
 * @param {((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null} reconcileLocation Optional reconciler.
 * @returns {UiWorkspaceLocation | null}
 */
function reconcileSingleLocation(rawLocation, options, reconcileLocation) {
    if (!isPlainObject(rawLocation) || typeof rawLocation.key !== "string") {
        return null;
    }
    const normalized = normalizeLocation(rawLocation, options.defaultTitle, options.cloneLocationData);
    if (!reconcileLocation) {
        return normalized;
    }
    const reconciled = reconcileLocation(normalized);
    if (!reconciled) {
        return null;
    }
    return normalizeLocation(reconciled, options.defaultTitle, options.cloneLocationData);
}

/**
 * Resolves options associated with `navigation`, falling back to defaults for synthetic objects.
 * @param {UiWindowNavigationState} navigation Window navigation state.
 * @returns {ResolvedNavigationOptions}
 */
function resolveNavigationOptions(navigation) {
    return NAVIGATION_OPTIONS.get(navigation) ?? normalizeNavigationOptions(null);
}

/**
 * Serializes one `UiWorkspaceLocation` into a plain JSON-safe object.
 * @param {UiWorkspaceLocation} location Source location.
 * @param {((data: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>) | null} serializeLocationData Optional data serializer.
 * @returns {UiWorkspaceLocation}
 */
function serializeLocation(location, serializeLocationData) {
    const rawData = isPlainObject(location.data) ? location.data : {};
    return {
        data: serializeLocationData ? cloneSafeRecord(serializeLocationData(rawData, location)) : cloneSafeRecord(rawData),
        icon: location.icon,
        key: location.key,
        kind: location.kind,
        title: location.title,
        tooltip: location.tooltip,
    };
}

/**
 * Steps history index by `delta` (`-1` or `+1`) and invokes `onNavigate`.
 * @param {UiWindowNavigationState} navigation Mutable navigation state.
 * @param {-1 | 1} delta History step direction.
 * @param {"back" | "forward"} reason Navigation reason.
 * @returns {boolean}
 */
function stepNavigationHistory(navigation, delta, reason) {
    if (!navigation || !Array.isArray(navigation.history)) {
        return false;
    }
    const nextIndex = navigation.historyIndex + delta;
    if (nextIndex < 0 || nextIndex >= navigation.history.length) {
        return false;
    }
    const options = resolveNavigationOptions(navigation);
    navigation.historyIndex = nextIndex;
    navigation.location = cloneLocation(navigation.history[nextIndex], options.cloneLocationData);
    options.onNavigate?.(navigation, navigation.location, reason);
    return true;
}

/**
 * @typedef {{
 *   cloneLocationData: (data: Record<string, unknown>) => Record<string, unknown>,
 *   createViewState: (location: UiWorkspaceLocation) => Record<string, unknown>,
 *   defaultTitle: string,
 *   isSameLocation: (first: UiWorkspaceLocation, second: UiWorkspaceLocation) => boolean,
 *   maxHistoryEntries: number,
 *   onNavigate: ((navigation: UiWindowNavigationState, location: UiWorkspaceLocation, reason: "back" | "forward" | "navigate" | "reset") => void) | null,
 * }} ResolvedNavigationOptions
 */
