// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Plugin `config.nom` normalization, view-mode validation, and epoch-guarded host config
 * read/write helpers shared by both explorer windows and the standalone Settings surface.
 */

import {
    MAX_PINNED_PATHS,
    OPTION_FOLDERS_FIRST,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_PATH,
    OPTION_SHOW_HIDDEN,
    OPTION_SORT_BY,
    OPTION_SORT_DIRECTION,
    OPTION_VIEW_MODE,
    readOwnValue,
} from "./file_browser_constants.js";
import {
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isWithinScalarLimit,
} from "./file_browser_path_security.js";
import { normalizePathCompareKey } from "./file_browser_paths.js";
import {
    createReadonlyStringSet,
    normalizeSortDirection,
    normalizeSortField,
} from "./file_browser_sort.js";

const INTERNAL_VIEW_MODES = new Set(["list", "grid"]);
const MAX_CONFIG_PATH_SCALARS = 512;

export const VALID_VIEW_MODES = createReadonlyStringSet(INTERNAL_VIEW_MODES);

/**
 * Loads and normalizes persisted plugin options from `config.get` guarded by `state.configEpoch`.
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {{ config: NormalizedPluginConfig, configEpoch: number }} state Target state holding config and epoch.
 * @param {string} pluginId Plugin identifier.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
export async function loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning) {
    if (typeof config?.get !== "function" || lifecycleSignal.aborted) {
        return;
    }
    const epoch = state.configEpoch + 1;
    state.configEpoch = epoch;
    try {
        const rawSection = await config.get({ kind: "plugin", name: pluginId });
        if (!lifecycleSignal.aborted && state.configEpoch === epoch) {
            state.config = normalizeConfigOptions(rawSection);
        }
    } catch (error) {
        logWarning("files.config_read_failed", error);
    }
}

/**
 * Normalizes persisted `config.nom` plugin preferences safely without prototype pollution.
 * @param {unknown} rawConfig Raw configuration section.
 * @returns {NormalizedPluginConfig}
 */
export function normalizeConfigOptions(rawConfig) {
    /** @type {NormalizedPluginConfig} */
    const defaults = {
        foldersFirst: true,
        hiddenPlaces: [],
        pinnedPaths: [],
        restoreSession: false,
        sessionPath: null,
        showHidden: false,
        sortBy: "name",
        sortDirection: "asc",
        viewMode: "list",
    };
    if (typeof rawConfig !== "object" || rawConfig === null || Array.isArray(rawConfig)) {
        return defaults;
    }
    const record = /** @type {Record<string, unknown>} */ (rawConfig);
    const sortBy = normalizeSortField(readOwnValue(record, OPTION_SORT_BY));
    return {
        foldersFirst: readOwnBool(record, OPTION_FOLDERS_FIRST, true),
        hiddenPlaces: readOwnSafePathList(record, OPTION_HIDDEN_PLACES),
        pinnedPaths: readOwnSafePathList(record, OPTION_PINNED_PATHS),
        restoreSession: readOwnBool(record, OPTION_RESTORE_SESSION, false),
        sessionPath: readOwnSafeSessionPath(record, OPTION_SESSION_PATH),
        showHidden: readOwnBool(record, OPTION_SHOW_HIDDEN, false),
        sortBy,
        sortDirection: normalizeSortDirection(readOwnValue(record, OPTION_SORT_DIRECTION), sortBy),
        viewMode: normalizeViewMode(readOwnValue(record, OPTION_VIEW_MODE)),
    };
}

/**
 * Normalizes a window view mode into `"list"` or `"grid"`.
 * @param {unknown} rawMode Raw view mode.
 * @returns {"grid" | "list"}
 */
export function normalizeViewMode(rawMode) {
    if (typeof rawMode === "string" && INTERNAL_VIEW_MODES.has(rawMode)) {
        return /** @type {"grid" | "list"} */ (rawMode);
    }
    return "list";
}

/**
 * Persists one plugin configuration option, calling `config.removeOption` for `null` or empty array values.
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {string} key Option key.
 * @param {ConfigValue | null} value Option value or `null` to remove.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
export async function persistConfigOption(config, key, value, logWarning) {
    if (typeof config?.setOption !== "function" && typeof config?.removeOption !== "function") {
        return;
    }
    try {
        if (value === null || (Array.isArray(value) && value.length === 0)) {
            if (typeof config.removeOption === "function") {
                await config.removeOption(key);
            }
        } else if (typeof config.setOption === "function") {
            await config.setOption(key, value);
        }
    } catch (error) {
        logWarning("files.config_write_failed", error);
    }
}

/**
 * Reads an own boolean property from `record` safely.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @param {boolean} fallback Default boolean value.
 * @returns {boolean}
 */
function readOwnBool(record, key, fallback) {
    const value = readOwnValue(record, key);
    return typeof value === "boolean" ? value : fallback;
}

/**
 * Reads a bounded array of safe vault or system paths from `record`, accepting both arrays
 * and single-string `STRAT-CONFIG 0.8.0` list projections.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @returns {Array<string>}
 */
function readOwnSafePathList(record, key) {
    const raw = readOwnValue(record, key);
    const items = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
    if (!items) {
        return [];
    }
    const result = [];
    const seen = new Set();
    const limit = Math.min(items.length, MAX_PINNED_PATHS);
    for (let index = 0; index < limit; index += 1) {
        const item = items[index];
        if (typeof item !== "string" || !isWithinScalarLimit(item, MAX_CONFIG_PATH_SCALARS)) {
            continue;
        }
        const isSystem = isSafeSystemPath(item);
        const isVault = !isSystem && isSafeVaultRelativePath(item);
        if (!isSystem && !isVault) {
            continue;
        }
        const compareKey = normalizePathCompareKey(item, isSystem ? "system" : "vault");
        if (seen.has(compareKey)) {
            continue;
        }
        seen.add(compareKey);
        result.push(item);
    }
    return result;
}

/**
 * Reads a bounded safe vault or system directory path for session restoration, or `null` when absent/invalid.
 * @param {Record<string, unknown>} record Source config object.
 * @param {string} key Option key.
 * @returns {string | null}
 */
function readOwnSafeSessionPath(record, key) {
    const raw = readOwnValue(record, key);
    if (typeof raw !== "string" || raw.length === 0 || !isWithinScalarLimit(raw, MAX_CONFIG_PATH_SCALARS)) {
        return null;
    }
    if (isSafeVaultRelativePath(raw) || isSafeSystemPath(raw)) {
        return raw;
    }
    return null;
}

/**
 * @typedef {{
 *   foldersFirst: boolean,
 *   hiddenPlaces: Array<string>,
 *   pinnedPaths: Array<string>,
 *   restoreSession: boolean,
 *   sessionPath: string | null,
 *   showHidden: boolean,
 *   sortBy: "kind" | "name" | "newest" | "oldest" | "size",
 *   sortDirection: "asc" | "desc",
 *   viewMode: "grid" | "list",
 * }} NormalizedPluginConfig
 */
