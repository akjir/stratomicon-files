// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Lightweight filesystem capability probes for desktop `context.systemFs` and Stratomicon Vault
 * fallback modes, shared between `fs_adapter.js`, `fs_adapter_vault.js`, and the standalone
 * Settings surface so `files-settings` never imports full filesystem mutation adapters.
 */

import { isSafeSystemPath, isTildeShorthand } from "../domain/file_browser_path_security.js";

/**
 * Probes host capabilities and places to compute desktop `ExplorerCapabilities` and cached path metadata.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop filesystem host API.
 * @param {ShellPluginContext["shell"]} shell Host shell API.
 * @param {string} [currentHomePath] Previously discovered absolute home path.
 * @returns {Promise<{ capabilities: import("./fs_adapter.js").ExplorerCapabilities, homePath: string, separator: "/" | "\\" }>}
 */
export async function buildSystemCapabilities(systemFs, shell, currentHomePath = "") {
    let rawCapabilities = null;
    if (typeof systemFs.getCapabilities === "function") {
        try {
            rawCapabilities = await systemFs.getCapabilities();
        } catch {
            rawCapabilities = null;
        }
    }
    let rawPlaces = null;
    if (typeof systemFs.listPlaces === "function") {
        try {
            rawPlaces = await systemFs.listPlaces();
        } catch {
            rawPlaces = null;
        }
    }
    const homePath = resolveSafeHomePlacePath(rawPlaces, currentHomePath);
    const platformCaps = await Promise.resolve(shell?.getPlatformCapabilities?.()).catch(() => null);
    const platform = rawCapabilities?.platform || platformCaps?.os || platformCaps?.platform || "linux";
    const separator = rawCapabilities?.pathSeparator === "\\" ? "\\" : "/";
    return {
        capabilities: {
            canChmod: Boolean(rawCapabilities?.canChmod && typeof systemFs.setExecutable === "function"),
            canCompress: Boolean(rawCapabilities?.canCompress && typeof systemFs.compressEntries === "function"),
            canCopy: Boolean(rawCapabilities?.canWrite && typeof systemFs.copyEntries === "function"),
            canCopyFolder: Boolean(rawCapabilities?.canWrite && typeof systemFs.copyEntries === "function"),
            canDeleteNonNom: Boolean(
                rawCapabilities?.canWrite && typeof systemFs.deletePermanently === "function"
            ),
            canMoveFolder: Boolean(rawCapabilities?.canWrite && typeof systemFs.moveEntries === "function"),
            canOpenExternally: Boolean(rawCapabilities?.canOpenWith && typeof systemFs.openWithApp === "function"),
            canOpenSystemFile: Boolean(rawCapabilities?.canRead !== false && typeof shell?.openSystemFile === "function"),
            canOpenTerminal: Boolean(
                rawCapabilities?.canOpenTerminal && typeof systemFs.openTerminal === "function"
            ),
            canOpenVaultFile: typeof shell?.openVaultFile === "function",
            canOpenWith: Boolean(rawCapabilities?.canOpenWith && typeof systemFs.listOpenWithApps === "function"),
            canRecents: Boolean(rawCapabilities?.canRecents && typeof systemFs.listRecents === "function"),
            canReveal: false,
            canTrash: Boolean(rawCapabilities?.canTrash && typeof systemFs.trashEntries === "function"),
            canWatch: Boolean(rawCapabilities?.canWatch && typeof systemFs.watchDirectory === "function"),
            canWrite: Boolean(rawCapabilities?.canWrite),
            homeLabel: "~",
            homePath: homePath || (separator === "\\" ? "C:\\" : "/"),
            mode: "system",
            pathSeparator: separator,
            platform,
        },
        homePath,
        separator,
    };
}

/**
 * Builds the capability descriptor for Vault fallback mode from active host APIs.
 * @param {Readonly<PluginFilesApi> | undefined} files Plugin files API.
 * @param {ShellPluginApi | undefined} shell Host Shell API.
 * @param {Readonly<ScopedPluginTransport> | undefined} transport Scoped host transport.
 * @returns {Promise<import("./fs_adapter.js").ExplorerCapabilities>}
 */
export async function buildVaultCapabilities(files, shell, transport) {
    const platformCaps = await Promise.resolve(shell?.getPlatformCapabilities?.()).catch(() => null);
    const hasTextCreate =
        typeof files?.createRawTextFile === "function" ||
        typeof transport?.createRawTextFile === "function" ||
        typeof transport?.saveRawTextFile === "function";
    return {
        canChmod: false,
        canCompress: false,
        canCopy:
            typeof files?.copyVaultFile === "function" ||
            (typeof transport?.readVaultFileBase64 === "function" && hasTextCreate),
        canCopyFolder: typeof files?.copyFolder === "function",
        canDeleteNonNom: typeof files?.deleteVaultFile === "function",
        canMoveFolder: typeof files?.moveFolder === "function",
        canOpenExternally: Boolean(
            typeof transport?.openFileExternally === "function" && platformCaps?.externalOpenSupported !== false
        ),
        canOpenSystemFile: false,
        canOpenTerminal: false,
        canOpenVaultFile: typeof shell?.openVaultFile === "function",
        canOpenWith: false,
        canRecents: true,
        canReveal: Boolean(
            typeof transport?.revealFileInExplorer === "function" &&
                platformCaps?.revealInExplorerSupported !== false
        ),
        canTrash: false,
        canWatch: Boolean(transport?.hasEventStream || transport?.kind === "plugin-bridge/1"),
        canWrite: Boolean(
            typeof transport?.createFolder === "function" || typeof files?.moveVaultFile === "function"
        ),
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
        platform: platformCaps?.os ?? platformCaps?.platform ?? "linux",
    };
}

/**
 * Probes active explorer capabilities directly from `context` without instantiating mutation adapters.
 * @param {ShellPluginContext} context Frozen plugin activation context.
 * @returns {Promise<import("./fs_adapter.js").ExplorerCapabilities>}
 */
export async function probeExplorerCapabilities(context) {
    const systemFs = context?.systemFs ?? null;
    if (systemFs && typeof systemFs.listDirectory === "function") {
        const resolved = await buildSystemCapabilities(systemFs, context.shell, "");
        return resolved.capabilities;
    }
    return buildVaultCapabilities(context?.files, context?.shell, context?.transport);
}

/**
 * Extracts the safest home directory path from raw host `systemFs.listPlaces()` entries.
 * @param {unknown} rawPlaces Raw places payload.
 * @param {string} fallbackHomePath Previously discovered home path.
 * @returns {string}
 */
function resolveSafeHomePlacePath(rawPlaces, fallbackHomePath) {
    if (!Array.isArray(rawPlaces)) {
        return fallbackHomePath;
    }
    let firstValidPath = "";
    for (const place of rawPlaces) {
        if (
            !place ||
            typeof place !== "object" ||
            typeof place.path !== "string" ||
            isTildeShorthand(place.path) ||
            !isSafeSystemPath(place.path)
        ) {
            continue;
        }
        if (place.kind === "home") {
            return place.path;
        }
        if (firstValidPath.length === 0) {
            firstValidPath = place.path;
        }
    }
    return firstValidPath || fallbackHomePath;
}
