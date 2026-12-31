// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Lightweight filesystem capability probes and place normalization for desktop `context.systemFs`
 * and Stratomicon Vault fallback modes, shared between `fs_adapter.js`, `fs_adapter_vault.js`,
 * and the standalone Settings surface so `files-settings` never imports full mutation adapters.
 */

import {
    isSafeSystemPath,
    isTildeShorthand,
    stripControlCharacters,
} from "../domain/file_browser_path_security.js";
import { extractBasename } from "../domain/file_browser_paths.js";

const MAX_LABEL_LENGTH = 128;
const SPECIAL_PLACE_ICONS = Object.freeze({
    documents: "documents",
    downloads: "download",
    music: "music",
    pictures: "image",
    videos: "video",
});

/**
 * Probes host capabilities, places, and platform metadata concurrently to compute desktop
 * `ExplorerCapabilities`, cached path metadata, and warm normalized places for startup reuse.
 * @param {Readonly<SystemFsHostApi>} systemFs Desktop filesystem host API.
 * @param {ShellPluginContext["shell"]} shell Host shell API.
 * @param {string} [currentHomePath] Previously discovered absolute home path.
 * @returns {Promise<{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   homePath: string,
 *   places: Array<SystemPlaceEntry> | null,
 *   separator: "/" | "\\",
 * }>}
 */
export async function buildSystemCapabilities(systemFs, shell, currentHomePath = "") {
    const rawCapsPromise =
        typeof systemFs.getCapabilities === "function"
            ? Promise.resolve()
                  .then(() => systemFs.getCapabilities())
                  .catch(() => null)
            : Promise.resolve(null);
    const rawPlacesPromise =
        typeof systemFs.listPlaces === "function"
            ? Promise.resolve()
                  .then(() => systemFs.listPlaces())
                  .catch(() => null)
            : Promise.resolve(null);
    const platformCapsPromise = Promise.resolve(shell?.getPlatformCapabilities?.()).catch(() => null);
    const [rawCapabilities, rawPlaces, platformCaps] = await Promise.all([
        rawCapsPromise,
        rawPlacesPromise,
        platformCapsPromise,
    ]);
    const places = Array.isArray(rawPlaces) ? normalizePlacesList(rawPlaces) : null;
    const homePath = resolveSafeHomePlacePath(places, currentHomePath);
    const platform = rawCapabilities?.platform || platformCaps?.os || platformCaps?.platform || "linux";
    const separator =
        rawCapabilities?.pathSeparator === "\\"
            ? "\\"
            : rawCapabilities?.pathSeparator === "/"
              ? "/"
              : String(platform).toLowerCase() === "windows"
                ? "\\"
                : "/";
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
            canOpenSystemFile: Boolean(rawCapabilities?.canRead === true && typeof shell?.openSystemFile === "function"),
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
        places,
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
 * Filters and sanitizes host `SystemPlaceEntry[]` items returned by `listPlaces`.
 * @param {unknown} rawPlaces Raw host places list.
 * @returns {Array<SystemPlaceEntry>}
 */
export function normalizePlacesList(rawPlaces) {
    if (!Array.isArray(rawPlaces)) {
        return [];
    }
    const places = [];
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
        const fallbackLabel = extractBasename(place.path) || place.path;
        const cleanLabel = stripControlCharacters(
            typeof place.label === "string" ? place.label : fallbackLabel,
            MAX_LABEL_LENGTH
        ).trim();
        const label = cleanLabel || fallbackLabel;
        places.push({
            availableBytes:
                typeof place.availableBytes === "number" && Number.isFinite(place.availableBytes)
                    ? place.availableBytes
                    : null,
            busType: typeof place.busType === "string" && place.busType.length > 0 ? place.busType : null,
            canEject: Boolean(place.canEject),
            canUnmount: Boolean(place.canUnmount),
            deviceId: typeof place.deviceId === "string" && place.deviceId.length > 0 ? place.deviceId : null,
            freeBytes:
                typeof place.freeBytes === "number" && Number.isFinite(place.freeBytes)
                    ? place.freeBytes
                    : null,
            fsType: typeof place.fsType === "string" && place.fsType.length > 0 ? place.fsType : null,
            icon:
                typeof place.icon === "string" && place.icon.length > 0
                    ? place.icon
                    : resolvePlaceIconName(label),
            id: typeof place.id === "string" && place.id.length > 0 ? place.id : place.path,
            isReadOnly: Boolean(place.isReadOnly),
            isRemovable: Boolean(place.isRemovable),
            kind: typeof place.kind === "string" && place.kind.length > 0 ? place.kind : "user_dir",
            label,
            path: place.path,
            totalBytes:
                typeof place.totalBytes === "number" && Number.isFinite(place.totalBytes)
                    ? place.totalBytes
                    : null,
            volumeLabel:
                typeof place.volumeLabel === "string" && place.volumeLabel.length > 0
                    ? stripControlCharacters(place.volumeLabel, MAX_LABEL_LENGTH).trim() || null
                    : null,
        });
    }
    return places;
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
 * Maps standard folder names (`Documents`, `Downloads`, `Music`, `Pictures`, `Videos`) to icon tokens.
 * @param {string} label Place display name.
 * @returns {string}
 */
export function resolvePlaceIconName(label) {
    const key = String(label ?? "").trim().toLowerCase();
    return Object.hasOwn(SPECIAL_PLACE_ICONS, key) ? SPECIAL_PLACE_ICONS[key] : "folder";
}

/**
 * Extracts the safest home directory path from normalized `SystemPlaceEntry[]` items.
 * @param {Array<SystemPlaceEntry> | null} places Normalized places list.
 * @param {string} fallbackHomePath Previously discovered home path.
 * @returns {string}
 */
function resolveSafeHomePlacePath(places, fallbackHomePath) {
    if (!Array.isArray(places) || places.length === 0) {
        return fallbackHomePath;
    }
    for (const place of places) {
        if (place.kind === "home") {
            return place.path;
        }
    }
    return places[0].path || fallbackHomePath;
}
