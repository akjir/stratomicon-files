// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Layer-0 shared constants, plugin event-channel helpers, and lightweight host capability
 * predicates shared across explorer runtime and standalone Settings surfaces.
 */

export const CONFLICT_ERROR_CODES = Object.freeze(
    new Set(["already_exists", "folder_already_exists", "system_fs_conflict", "target_path_exists"])
);
export const DEFAULT_MAX_HISTORY = 64;
export const FORBIDDEN_KEYS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
export const JOB_CANCELLED_ERROR_CODE = "system_fs_job_cancelled";
export const LEFT_DRAWER_VIEW_ID = "files-places";
export const MAX_BATCH_RENAME_ENTRIES = 2000;
export const MAX_JOB_ID_LENGTH = 128;
export const MAX_PINNED_PATHS = 64;
export const MAX_RECENTS = 40;
export const OPTION_FOLDERS_FIRST = "folders_first";
export const OPTION_HIDDEN_PLACES = "hidden_places";
export const OPTION_PINNED_PATHS = "pinned_paths";
export const OPTION_RESTORE_SESSION = "restore_session";
export const OPTION_SESSION_PATH = "session_path";
export const OPTION_SHOW_HIDDEN = "show_hidden";
export const OPTION_SORT_BY = "sort_by";
export const OPTION_SORT_DIRECTION = "sort_direction";
export const OPTION_VIEW_MODE = "view_mode";
export const PLUGIN_EVENT_TOPICS = Object.freeze({
    FS_MUTATED: "fs-mutated",
});
export const PLUGIN_ID = "stratomicon-files";
export const RIGHT_DRAWER_VIEW_ID = "files-inspector";
export const SETTINGS_SECTION_ID = "files-settings";
export const SORT_MENU_OPTIONS = Object.freeze([
    Object.freeze({ label: "Name", value: "name" }),
    Object.freeze({ label: "Kind", value: "kind" }),
    Object.freeze({ label: "Newest", value: "newest" }),
    Object.freeze({ label: "Oldest", value: "oldest" }),
    Object.freeze({ label: "Size", value: "size" }),
]);
export const WINDOW_SLOT_ID = "files-browser";
export const WINDOW_TYPE_ID = "stratomicon-files:files-browser";

/**
 * Builds a plugin-scoped host event topic string (`${pluginId}:${suffix}`).
 * @param {string | null | undefined} pluginId Active plugin identifier.
 * @param {string} topicSuffix Plugin-local event suffix from `PLUGIN_EVENT_TOPICS`.
 * @returns {string}
 */
export function buildPluginEventTopic(pluginId, topicSuffix) {
    const resolvedId = typeof pluginId === "string" && pluginId.length > 0 ? pluginId : PLUGIN_ID;
    return `${resolvedId}:${topicSuffix}`;
}

/**
 * Returns the conservative initial Vault capabilities before the async host probe completes.
 * @returns {import("../adapters/fs_adapter.js").ExplorerCapabilities}
 */
export function createDefaultVaultCapabilities() {
    return {
        canChmod: false,
        canCompress: false,
        canCopy: false,
        canCopyFolder: false,
        canDeleteNonNom: false,
        canMoveFolder: false,
        canOpenExternally: false,
        canOpenSystemFile: false,
        canOpenTerminal: false,
        canOpenVaultFile: false,
        canOpenWith: false,
        canRecents: true,
        canReveal: false,
        canTrash: false,
        canWatch: false,
        canWrite: false,
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
        platform: "linux",
    };
}

/**
 * Emits a plugin-scoped event through `shell.emit(...)` safely across external `plugin-bridge/1`
 * promises and isolated test doubles without leaking unhandled rejections.
 * @param {Partial<ShellPluginApi> | null | undefined} shell Host Shell API.
 * @param {string | null | undefined} pluginId Active plugin identifier.
 * @param {string} topicSuffix Event suffix from `PLUGIN_EVENT_TOPICS`.
 * @param {Record<string, unknown>} payload Structured event payload.
 */
export function emitPluginEvent(shell, pluginId, topicSuffix, payload) {
    if (typeof shell?.emit !== "function") {
        return;
    }
    try {
        void Promise.resolve(shell.emit(buildPluginEventTopic(pluginId, topicSuffix), payload)).catch(() => {});
    } catch {
        // Ignore host event broadcast errors in isolated test doubles or teardown.
    }
}

/**
 * Returns true when Stratomicon provides `context.state` session status/persistence APIs.
 * @param {Partial<ShellPluginContext> | null | undefined} context Plugin activation context.
 * @returns {boolean}
 */
export function hasHostWorkspaceStateApi(context) {
    const hostState = context?.state;
    return Boolean(typeof hostState?.isEnabled === "function");
}

/**
 * Returns true when `windowShell` exposes Stratomicon `0.5.0` per-window state persistence.
 * @param {Partial<WindowShellApi> | null | undefined} windowShell Mounted window mini-shell API.
 * @returns {boolean}
 */
export function hasWindowStateProvider(windowShell) {
    return typeof windowShell?.registerStateProvider === "function";
}

/**
 * Reads an own property safely via `Object.hasOwn`.
 * @param {Record<string, unknown> | null | undefined} record Source record.
 * @param {string} key Property key.
 * @returns {unknown}
 */
export function readOwnValue(record, key) {
    return record && typeof record === "object" && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Validates that Stratomicon injected the complete frozen 7-namespace `context.ui` (`stratomicon-ui`).
 * @param {unknown} rawUi Candidate `context.ui` value.
 * @returns {Readonly<StratomiconUiApi>}
 */
export function requireStratomiconUi(rawUi) {
    if (!rawUi || typeof rawUi !== "object") {
        throw new Error("Files requires host-provided context.ui (stratomicon-ui).");
    }
    const candidate = /** @type {Record<string, any>} */ (rawUi);
    if (
        typeof candidate.version !== "string" ||
        candidate.version.length === 0 ||
        typeof candidate.components?.createButton !== "function" ||
        typeof candidate.components?.createCard !== "function" ||
        typeof candidate.components?.createEmptyState !== "function" ||
        typeof candidate.components?.createIconButton !== "function" ||
        typeof candidate.components?.createProgressBar !== "function" ||
        typeof candidate.components?.createSelect !== "function" ||
        typeof candidate.components?.createSurface !== "function" ||
        typeof candidate.components?.createToggle !== "function" ||
        typeof candidate.dom?.createDisposableScope !== "function" ||
        typeof candidate.dom?.createElement !== "function" ||
        typeof candidate.dom?.createSvgIcon !== "function" ||
        typeof candidate.dom?.observeTileVisibility !== "function" ||
        typeof candidate.overlays?.createOverlayService !== "function" ||
        typeof candidate.pointerDrag?.createPointerDragController !== "function" ||
        typeof candidate.selection?.createSelectionState !== "function" ||
        typeof candidate.selection?.getSelectedIds !== "function" ||
        typeof candidate.shortcuts?.createShortcutManager !== "function" ||
        typeof candidate.theme?.createStyleScope !== "function" ||
        !candidate.theme?.UI_TOKENS ||
        !candidate.theme?.UI_Z_INDEX
    ) {
        throw new Error(
            "Files received an incomplete context.ui (stratomicon-ui) host namespace."
        );
    }
    return /** @type {Readonly<StratomiconUiApi>} */ (rawUi);
}

/**
 * Resolves whether the host exposes `STRAT-PLUGIN-025` `shell.clipboard` and whether `clipboard:read`
 * and `clipboard:write` are approved for this plugin.
 * @param {Partial<ShellPluginContext> | null | undefined} context Plugin activation context.
 * @returns {{ canRead: boolean, canWrite: boolean, hostManaged: boolean }}
 */
export function resolveClipboardCapabilities(context) {
    const shellClipboard = context?.shell?.clipboard ?? null;
    const hasHostClipboard =
        shellClipboard !== null &&
        typeof shellClipboard.getInfo === "function" &&
        typeof shellClipboard.read === "function" &&
        typeof shellClipboard.write === "function";
    if (!hasHostClipboard) {
        return { canRead: true, canWrite: true, hostManaged: false };
    }
    const plugin = context?.plugin ?? null;
    if (plugin?.origin === "external" && Array.isArray(plugin.approvedHostPermissions)) {
        const declared = Array.isArray(plugin.permissions) ? plugin.permissions : [];
        const approved = plugin.approvedHostPermissions;
        return {
            canRead: declared.includes("clipboard:read") && approved.includes("clipboard:read"),
            canWrite: declared.includes("clipboard:write") && approved.includes("clipboard:write"),
            hostManaged: true,
        };
    }
    return { canRead: true, canWrite: true, hostManaged: true };
}

/**
 * Returns true when `capabilities` supports copying directories (falling back to non-vault default
 * for legacy mocks without an explicit `canCopyFolder` boolean).
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active capabilities.
 * @returns {boolean}
 */
export function supportsFolderCopy(capabilities) {
    return typeof capabilities?.canCopyFolder === "boolean"
        ? capabilities.canCopyFolder
        : capabilities?.mode !== "vault";
}
