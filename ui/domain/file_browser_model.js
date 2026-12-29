// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Explorer location descriptors, window view-state constructors/cloners, and Tile Window header
 * metadata resolution for `stratomicon-files`.
 */

import { VALID_VIEW_MODES } from "./file_browser_config.js";
import { stripControlCharacters } from "./file_browser_path_security.js";
import {
    extractLocationTitle,
    getLocationPath,
    getParentPath,
    normalizePathCompareKey,
} from "./file_browser_paths.js";

const DEFAULT_WINDOW_TITLE = "Files";
const MAX_WINDOW_HEADER_CHARS = 128;

/**
 * Creates a deep defensive copy of `ExplorerViewState` for rollback snapshots.
 * @param {Record<string, unknown> | null | undefined} rawState Source view state.
 * @returns {ExplorerViewState}
 */
export function cloneExplorerViewState(rawState) {
    const source = rawState && typeof rawState === "object" ? rawState : null;
    const expandedDirs =
        source?.expandedDirs instanceof Set ? new Set(source.expandedDirs) : new Set();
    const rawViewMode = typeof source?.viewMode === "string" ? source.viewMode : null;
    return {
        expandedDirs,
        searchOpen: Boolean(source?.searchOpen),
        searchQuery: typeof source?.searchQuery === "string" ? source.searchQuery : "",
        viewMode:
            rawViewMode && VALID_VIEW_MODES.has(rawViewMode)
                ? /** @type {"grid" | "list"} */ (rawViewMode)
                : null,
    };
}

/**
 * Normalizes a directory, recents, or trash location into a `STRAT-UIKIT` `UiWorkspaceLocation`.
 * @param {{ data?: { path?: string } | null, icon?: string | null, key?: string, kind?: string, path?: string, title?: string, tooltip?: string } | null | undefined} rawLocation Candidate location descriptor.
 * @param {string} [homeLabel] Fallback root label.
 * @returns {UiWorkspaceLocation}
 */
export function createExplorerLocation(rawLocation, homeLabel = "Vault") {
    const kind =
        rawLocation?.kind === "recents" || rawLocation?.kind === "trash"
            ? rawLocation.kind
            : "directory";
    const path = kind === "directory" ? getLocationPath(rawLocation) : "";
    const key = kind === "directory" ? path : kind;
    const title =
        typeof rawLocation?.title === "string" && rawLocation.title.length > 0
            ? rawLocation.title
            : extractLocationTitle({ kind, path }, homeLabel);
    const tooltip =
        typeof rawLocation?.tooltip === "string" && rawLocation.tooltip.length > 0
            ? rawLocation.tooltip
            : path || title;
    const icon =
        typeof rawLocation?.icon === "string" && rawLocation.icon.length > 0
            ? rawLocation.icon
            : null;
    return {
        data: { path },
        icon,
        key,
        kind,
        title,
        tooltip,
    };
}

/**
 * Creates initial plugin-owned view state stored inside `UiWindowNavigationState.state`.
 * @returns {ExplorerViewState}
 */
export function createExplorerViewState() {
    return {
        expandedDirs: new Set(),
        searchOpen: false,
        searchQuery: "",
        viewMode: null,
    };
}

/**
 * Returns the typed plugin-owned `ExplorerViewState` on `navigation.state`, initializing if missing.
 * @param {UiWindowNavigationState | null | undefined} navigation Window navigation state.
 * @returns {ExplorerViewState}
 */
export function getExplorerViewState(navigation) {
    if (!navigation || typeof navigation !== "object") {
        return createExplorerViewState();
    }
    const existing = navigation.state;
    if (
        existing &&
        typeof existing === "object" &&
        existing.expandedDirs instanceof Set &&
        typeof existing.searchOpen === "boolean" &&
        typeof existing.searchQuery === "string" &&
        (existing.viewMode === null ||
            (typeof existing.viewMode === "string" && VALID_VIEW_MODES.has(existing.viewMode)))
    ) {
        return /** @type {ExplorerViewState} */ (existing);
    }
    const normalized = cloneExplorerViewState(existing);
    navigation.state = normalized;
    return normalized;
}

/**
 * Resolves the sanitized Tile Window title (current folder or virtual view name) and optional
 * disambiguating path subtitle for `windowShell.setTitle` / `windowShell.setSubtitle`.
 * @param {UiWorkspaceLocation | null | undefined} location Active window location.
 * @param {Partial<import("../adapters/fs_adapter.js").ExplorerCapabilities> | null | undefined} capabilities Active adapter capabilities.
 * @param {ReadonlyArray<SystemPlaceEntry> | null} [places] Optional host places list for home-label alignment.
 * @returns {{ subtitle: string | null, title: string }}
 */
export function resolveWindowShellHeaderMeta(location, capabilities, places = null) {
    const mode = capabilities?.mode === "system" ? "system" : "vault";
    const homeLabel =
        typeof capabilities?.homeLabel === "string" && capabilities.homeLabel.length > 0
            ? capabilities.homeLabel
            : mode === "system"
              ? "~"
              : "Vault";
    const readableHomeTitle = homeLabel === "~" ? "Home" : homeLabel;

    if (!location || location.kind !== "directory") {
        const rawVirtualTitle =
            location?.kind === "recents"
                ? "Recents"
                : location?.kind === "trash"
                  ? "Trash"
                  : typeof location?.title === "string" && location.title.length > 0
                    ? location.title
                    : DEFAULT_WINDOW_TITLE;
        const title =
            stripControlCharacters(rawVirtualTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
        return { subtitle: null, title };
    }

    const rawPath = getLocationPath(location).trim();
    if (rawPath.length === 0) {
        const title =
            stripControlCharacters(readableHomeTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
        return { subtitle: null, title };
    }

    const homePath = typeof capabilities?.homePath === "string" ? capabilities.homePath.trim() : "";
    const isTildeRoot = mode === "system" && rawPath === "~";
    const effectivePath = isTildeRoot && homePath.length > 0 ? homePath : rawPath;
    const hasSystemParent = mode === "system" && getParentPath(effectivePath, "system") !== null;
    const matchesSystemHome =
        mode === "system" &&
        (isTildeRoot ||
            (hasSystemParent &&
                homePath.length > 0 &&
                normalizePathCompareKey(effectivePath, "system") ===
                    normalizePathCompareKey(homePath, "system")));
    const homePlaceLabel = matchesSystemHome ? resolveHomePlaceLabel(effectivePath, places) : null;
    const rawTitle = matchesSystemHome
        ? homePlaceLabel || readableHomeTitle
        : extractLocationTitle(location, readableHomeTitle);
    const title = stripControlCharacters(rawTitle, MAX_WINDOW_HEADER_CHARS).trim() || DEFAULT_WINDOW_TITLE;
    const cleanPath = stripControlCharacters(effectivePath, MAX_WINDOW_HEADER_CHARS).trim();
    const includeSubtitle =
        cleanPath.length > 0 && cleanPath !== title && (mode !== "system" || hasSystemParent);
    return { subtitle: includeSubtitle ? cleanPath : null, title };
}

/**
 * Finds the matching `home` place label for `targetPath` when host places are loaded.
 * @param {string} targetPath Normalized desktop home directory path.
 * @param {ReadonlyArray<SystemPlaceEntry> | null} places Host places list.
 * @returns {string | null}
 */
function resolveHomePlaceLabel(targetPath, places) {
    if (!Array.isArray(places) || places.length === 0) {
        return null;
    }
    const targetKey = normalizePathCompareKey(targetPath, "system");
    for (const place of places) {
        if (
            place?.kind !== "home" ||
            typeof place.path !== "string" ||
            typeof place.label !== "string" ||
            place.path.length === 0
        ) {
            continue;
        }
        if (normalizePathCompareKey(place.path, "system") !== targetKey) {
            continue;
        }
        const cleaned = stripControlCharacters(place.label, MAX_WINDOW_HEADER_CHARS).trim();
        if (cleaned.length > 0 && cleaned !== "~") {
            return cleaned;
        }
    }
    return null;
}

/**
 * @typedef {{
 *   expandedDirs: Set<string>,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   viewMode: "grid" | "list" | null,
 * }} ExplorerViewState
 */
