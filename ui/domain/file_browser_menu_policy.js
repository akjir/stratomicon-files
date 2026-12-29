// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure `STRAT-PLUGIN-023` host context-menu budgeting (`<= 32` total nodes across depth `<= 4`
 * over `plugin-bridge/1`), submenu overflow-tail tracking, and typed single-object
 * `ShellActionContext` builders (`vault-file`, `vault-folder`, `stratomicon-files:*`).
 */

import { PLUGIN_ID } from "./file_browser_constants.js";
import { isSafeVaultRelativePath, stripControlCharacters } from "./file_browser_path_security.js";
import {
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_paths.js";

export const MAX_HOST_CONTEXT_MENU_DEPTH = 4;
export const MAX_HOST_CONTEXT_MENU_ITEMS = 32;

const MAX_CONTEXT_EXTENSION_CHARS = 32;
const MAX_CONTEXT_PATH_CHARS = 128;
const PLUGIN_ID_PREFIX = PLUGIN_ID;
/** @type {WeakMap<object, ContextMenuItem>} */
const SUBMENU_OVERFLOW_TAIL = new WeakMap();

/**
 * Enforces Stratomicon's `plugin-bridge/1` context-menu bounds (`<= 32` total nodes across depth
 * `<= 4`, counting separators and nested submenu children) while reserving top-level items first
 * so large `Open with >` lists never truncate trailing root actions such as `Rename...` or `Trash`.
 * @param {ReadonlyArray<ContextMenuItem>} rawItems Raw context menu items.
 * @param {{ maxDepth?: number, maxItems?: number }} [options] Optional budget overrides.
 * @returns {Array<ContextMenuItem>}
 */
export function budgetContextMenuItems(rawItems, options = {}) {
    const maxItems =
        typeof options?.maxItems === "number" && Number.isSafeInteger(options.maxItems) && options.maxItems > 0
            ? options.maxItems
            : MAX_HOST_CONTEXT_MENU_ITEMS;
    const maxDepth =
        typeof options?.maxDepth === "number" && Number.isSafeInteger(options.maxDepth) && options.maxDepth > 0
            ? options.maxDepth
            : MAX_HOST_CONTEXT_MENU_DEPTH;
    const topLevel = clampMenuLevelCount(cleanMenuSeparators(rawItems), maxItems);
    if (topLevel.length === 0) {
        return [];
    }
    const remainingBudget = { slots: Math.max(0, maxItems - topLevel.length) };
    return projectMenuLevelWithBudget(topLevel, 1, maxDepth, remainingBudget);
}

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

/**
 * Registers an optional overflow tail item appended by `budgetContextMenuItems` when `submenuItem`'s
 * children are truncated to stay within the `plugin-bridge/1` 32-item cap.
 * @param {object} submenuItem Parent submenu item reference.
 * @param {ContextMenuItem} tailItem Overflow tail descriptor.
 */
export function registerSubmenuOverflowTail(submenuItem, tailItem) {
    if (submenuItem && typeof submenuItem === "object") {
        SUBMENU_OVERFLOW_TAIL.set(submenuItem, tailItem);
    }
}

/**
 * Clamps a single menu level to `maxCount` nodes, stripping separators first before slicing action items.
 * @param {Array<ContextMenuItem>} items Cleaned single-level items.
 * @param {number} maxCount Maximum allowed nodes for this level.
 * @returns {Array<ContextMenuItem>}
 */
function clampMenuLevelCount(items, maxCount) {
    if (maxCount <= 0 || items.length === 0) {
        return [];
    }
    if (items.length <= maxCount) {
        return items;
    }
    const withoutSeparators = items.filter((item) => item.type !== "separator");
    return withoutSeparators.slice(0, maxCount);
}

/**
 * Filters invalid descriptors and removes leading, trailing, and consecutive separators.
 * @param {ReadonlyArray<ContextMenuItem> | null | undefined} rawItems Candidate menu items.
 * @returns {Array<ContextMenuItem>}
 */
function cleanMenuSeparators(rawItems) {
    if (!Array.isArray(rawItems)) {
        return [];
    }
    /** @type {Array<ContextMenuItem>} */
    const cleaned = [];
    for (const item of rawItems) {
        if (!item || typeof item !== "object") {
            continue;
        }
        if (item.type === "separator") {
            if (cleaned.length > 0 && cleaned[cleaned.length - 1].type !== "separator") {
                cleaned.push({ type: "separator" });
            }
            continue;
        }
        if (typeof item.label === "string" && item.label.length > 0) {
            cleaned.push(item);
        }
    }
    while (cleaned.length > 0 && cleaned[cleaned.length - 1].type === "separator") {
        cleaned.pop();
    }
    return cleaned;
}

/**
 * Recursively budgets submenu children within `remainingBudget.slots` and `maxDepth`, preserving
 * registered overflow tail items (such as `More apps in Details...`) when truncating a submenu.
 * @param {Array<ContextMenuItem>} levelItems Pre-reserved items at `depth`.
 * @param {number} depth Current 1-based depth.
 * @param {number} maxDepth Maximum allowed depth (`4`).
 * @param {{ slots: number }} remainingBudget Shared mutable remaining node counter.
 * @returns {Array<ContextMenuItem>}
 */
function projectMenuLevelWithBudget(levelItems, depth, maxDepth, remainingBudget) {
    /** @type {Array<ContextMenuItem>} */
    const out = [];
    for (const rawItem of levelItems) {
        if (rawItem.type === "separator") {
            out.push({ type: "separator" });
            continue;
        }
        const hasChildren = Array.isArray(rawItem.children) && rawItem.children.length > 0;
        if (!hasChildren) {
            out.push(rawItem);
            continue;
        }
        if (depth >= maxDepth || remainingBudget.slots <= 0) {
            if (typeof rawItem.onSelect === "function") {
                const { children: _droppedChildren, ...leafCopy } = rawItem;
                out.push(leafCopy);
            }
            continue;
        }
        const cleanedChildren = cleanMenuSeparators(rawItem.children);
        const overflowTail = SUBMENU_OVERFLOW_TAIL.get(rawItem) ?? null;
        let selectedChildren;
        if (cleanedChildren.length > remainingBudget.slots) {
            if (overflowTail !== null && remainingBudget.slots >= 2) {
                const head = clampMenuLevelCount(cleanedChildren, remainingBudget.slots - 1);
                while (head.length > 0 && head[head.length - 1].type === "separator") {
                    head.pop();
                }
                selectedChildren = [...head, overflowTail];
            } else {
                selectedChildren = clampMenuLevelCount(cleanedChildren, remainingBudget.slots);
            }
        } else {
            selectedChildren = cleanedChildren;
        }
        remainingBudget.slots = Math.max(0, remainingBudget.slots - selectedChildren.length);
        const budgetedChildren = projectMenuLevelWithBudget(
            selectedChildren,
            depth + 1,
            maxDepth,
            remainingBudget
        );
        if (budgetedChildren.length > 0) {
            out.push({ ...rawItem, children: budgetedChildren });
        } else if (typeof rawItem.onSelect === "function") {
            const { children: _droppedChildren, ...leafCopy } = rawItem;
            out.push(leafCopy);
        }
    }
    return cleanMenuSeparators(out);
}

/**
 * Resolves a validated vault-relative path (`""` allowed for directories) for `entry`, or `null`
 * when the entry lies outside the active vault or fails vault path validation.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Candidate explorer entry.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {string | null} activeVaultPath Active vault root path.
 * @returns {string | null}
 */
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

/**
 * Strips control/BiDi characters and clamps file extensions emitted in `context.data`.
 * @param {unknown} rawExtension Raw entry extension.
 * @returns {string}
 */
function sanitizeContextExtension(rawExtension) {
    if (typeof rawExtension !== "string" || rawExtension.length === 0) {
        return "";
    }
    return stripControlCharacters(rawExtension).trim().slice(0, MAX_CONTEXT_EXTENSION_CHARS).toLowerCase();
}
