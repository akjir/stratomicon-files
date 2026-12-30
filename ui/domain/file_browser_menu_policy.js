// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure `STRAT-PLUGIN-023` typed single-object `ShellActionContext` builders (`vault-file`,
 * `vault-folder`, `stratomicon-files:*`) enforcing the `128`-char `plugin-bridge/1` context
 * value limit. Host `shell.openContextMenu` handles 32-node / depth-4 overflow budgeting natively.
 */

import { PLUGIN_ID } from "./file_browser_constants.js";
import { isSafeVaultRelativePath, stripControlCharacters } from "./file_browser_path_security.js";
import {
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_paths.js";

const MAX_CONTEXT_EXTENSION_CHARS = 32;
const MAX_CONTEXT_PATH_CHARS = 128;
const PLUGIN_ID_PREFIX = PLUGIN_ID;

/**
 * Builds the typed `STRAT-PLUGIN-023` context descriptor for empty-pane background menus.
 * @param {{ canWrite: boolean, locationKind: string, mode: "system" | "vault", showHidden: boolean }} options Empty-pane metadata.
 * @returns {ShellActionContext}
 */
export function buildEmptyPaneContextMenuContext(options) {
    return {
        data: {
            canWrite: Boolean(options.canWrite),
            locationKind: String(options.locationKind ?? "directory"),
            mode: options.mode === "system" ? "system" : "vault",
            showHidden: Boolean(options.showHidden),
        },
        kind: `${PLUGIN_ID_PREFIX}:empty-pane`,
    };
}

/**
 * Builds a single-object `STRAT-PLUGIN-023` context descriptor for an entry context menu.
 * Emits standard `"vault-file"` / `"vault-folder"` for single non-trashed in-vault entries whose
 * vault-relative path fits within the `128`-char `plugin-bridge/1` context value limit so cross-plugin
 * actions never receive truncated paths; emits plugin-namespaced custom contexts otherwise.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Right-clicked entry.
 * @param {{
 *   activeVaultPath?: string | null,
 *   isPinned: boolean,
 *   isTrashView: boolean,
 *   mode: "system" | "vault",
 *   selectedEntries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 * }} options Context metadata.
 * @returns {ShellActionContext}
 */
export function buildEntryContextMenuContext(entry, options) {
    const { activeVaultPath = null, isPinned, isTrashView, mode, selectedEntries } = options;
    const selectionCount = Array.isArray(selectedEntries) ? selectedEntries.length : 1;
    if (isTrashView || (entry.trashId !== null && entry.trashId !== undefined)) {
        return {
            data: {
                isDir: Boolean(entry.isDir),
                selectionCount,
            },
            kind: `${PLUGIN_ID_PREFIX}:trash-entry`,
        };
    }
    const isSingleRegularEntry = selectionCount === 1 && !entry.isSymlink;
    if (isSingleRegularEntry) {
        const vaultRelativePath = resolveSafeContextVaultPath(entry, mode, activeVaultPath);
        if (vaultRelativePath !== null && vaultRelativePath.length <= MAX_CONTEXT_PATH_CHARS) {
            if (entry.isDir) {
                return {
                    data: {
                        folderPath: vaultRelativePath,
                        mode,
                    },
                    kind: "vault-folder",
                };
            }
            if (vaultRelativePath.length > 0) {
                return {
                    data: {
                        extension: sanitizeContextExtension(entry.extension),
                        mode,
                        relativePath: vaultRelativePath,
                    },
                    kind: "vault-file",
                };
            }
        }
    }
    if (entry.isDir) {
        return {
            data: {
                isPinned: Boolean(isPinned),
                mode,
                selectionCount,
            },
            kind: `${PLUGIN_ID_PREFIX}:folder`,
        };
    }
    return {
        data: {
            extension: sanitizeContextExtension(entry.extension),
            isSymlink: Boolean(entry.isSymlink),
            mode,
            selectionCount,
        },
        kind: `${PLUGIN_ID_PREFIX}:file`,
    };
}

/**
 * Builds the typed `STRAT-PLUGIN-023` context descriptor for a sidebar place context menu.
 * @param {SystemPlaceEntry} place Sidebar place descriptor.
 * @param {{ isHome: boolean, isPinned: boolean }} options Place metadata.
 * @returns {ShellActionContext}
 */
export function buildSidebarPlaceContextMenuContext(place, options) {
    return {
        data: {
            isHome: Boolean(options.isHome),
            isPinned: Boolean(options.isPinned),
            placeKind: String(place?.kind ?? "user_dir"),
        },
        kind: `${PLUGIN_ID_PREFIX}:sidebar-place`,
    };
}

function resolveSafeContextVaultPath(entry, mode, activeVaultPath) {
    if (typeof entry?.path !== "string") {
        return null;
    }
    if (mode === "vault") {
        if (entry.isDir && entry.path === "") {
            return "";
        }
        return isSafeVaultRelativePath(entry.path) ? entry.path : null;
    }
    if (typeof activeVaultPath !== "string" || activeVaultPath.length === 0) {
        return null;
    }
    return entry.isDir
        ? resolveVaultDirRelativePathFromSystemPath(entry.path, activeVaultPath)
        : resolveVaultRelativePathFromSystemPath(entry.path, activeVaultPath);
}

function sanitizeContextExtension(rawExtension) {
    if (typeof rawExtension !== "string" || rawExtension.length === 0) {
        return "";
    }
    return stripControlCharacters(rawExtension).trim().slice(0, MAX_CONTEXT_EXTENSION_CHARS).toLowerCase();
}
