// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Resolves and imports Stratomicon's built-in `stratomicon-ui` package (`context.ui`) and
 * official Plugin Dev SDK test host (`createPluginTestHost`, `loadPluginDescriptorFromDir`)
 * from `STRATOMICON_SDK_DIR`, `STRATOMICON_UI_PATH`, a sibling `../stratomicon` checkout,
 * or a linked worktree's primary checkout sibling.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const STRATOMICON_SDK_TEST_HOST_SEGMENTS = ["stratomicon", "sdk", "plugin-test-host", "index.mjs"];
const STRATOMICON_UI_RELATIVE_SEGMENTS = ["stratomicon", "frontend", "stratomicon-ui", "index.js"];

function isRegularFile(targetPath) {
    return fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
}

function resolvePrimaryRootFromLinkedWorktree(repoRoot) {
    const dotGitPath = path.join(repoRoot, ".git");
    if (!isRegularFile(dotGitPath)) {
        return null;
    }
    const dotGitText = fs.readFileSync(dotGitPath, "utf8");
    const gitDirMatch = /^gitdir:\s*(.+)$/im.exec(dotGitText);
    if (!gitDirMatch) {
        return null;
    }
    const gitDir = path.resolve(repoRoot, gitDirMatch[1].trim());
    const commonDirPath = path.join(gitDir, "commondir");
    if (!isRegularFile(commonDirPath)) {
        return null;
    }
    const commonDirRaw = fs.readFileSync(commonDirPath, "utf8").trim();
    if (!commonDirRaw) {
        return null;
    }
    const commonGitDir = path.resolve(gitDir, commonDirRaw);
    return path.dirname(commonGitDir);
}

/**
 * Resolves the filesystem path to Stratomicon's official Plugin Dev SDK test host module
 * (`sdk/plugin-test-host/index.mjs` or extracted `<sdkDir>/test-host/index.mjs`), or `null`
 * when unavailable.
 * @param {{ env?: Record<string, string | undefined>, repoRoot?: string }} [options]
 * @returns {string | null}
 */
export function resolveStratomiconSdkTestHostPath(options = {}) {
    const env = options.env ?? process.env;
    const repoRoot = options.repoRoot ?? REPOSITORY_ROOT;
    const sdkOverride = env.STRATOMICON_SDK_DIR?.trim() ?? "";
    const candidates = [];

    if (sdkOverride.length > 0) {
        const resolvedSdk = path.resolve(sdkOverride);
        candidates.push(
            path.join(resolvedSdk, "test-host", "index.mjs"),
            path.join(resolvedSdk, "plugin-test-host", "index.mjs")
        );
    }

    const uiOverride = env.STRATOMICON_UI_PATH?.trim() ?? "";
    if (uiOverride.length > 0) {
        const resolvedUi = path.resolve(uiOverride);
        const uiDir =
            fs.existsSync(resolvedUi) && fs.statSync(resolvedUi).isDirectory()
                ? resolvedUi
                : path.dirname(resolvedUi);
        candidates.push(path.resolve(uiDir, "..", "..", "sdk", "plugin-test-host", "index.mjs"));
    }

    candidates.push(path.resolve(repoRoot, "..", ...STRATOMICON_SDK_TEST_HOST_SEGMENTS));
    const primaryRoot = resolvePrimaryRootFromLinkedWorktree(repoRoot);
    if (primaryRoot) {
        candidates.push(path.resolve(primaryRoot, "..", ...STRATOMICON_SDK_TEST_HOST_SEGMENTS));
    }
    candidates.push(path.resolve(repoRoot, "..", "..", ...STRATOMICON_SDK_TEST_HOST_SEGMENTS));

    for (const candidatePath of candidates) {
        if (isRegularFile(candidatePath)) {
            return candidatePath;
        }
    }
    return null;
}

/**
 * Resolves the filesystem path to Stratomicon's `frontend/stratomicon-ui/index.js` module.
 * @param {{ env?: Record<string, string | undefined>, repoRoot?: string }} [options]
 * @returns {string}
 */
export function resolveStratomiconUiEntryPath(options = {}) {
    const env = options.env ?? process.env;
    const repoRoot = options.repoRoot ?? REPOSITORY_ROOT;
    const rawOverride = env.STRATOMICON_UI_PATH?.trim() ?? "";

    if (rawOverride.length > 0) {
        const resolvedOverride = path.resolve(rawOverride);
        const candidatePath =
            fs.existsSync(resolvedOverride) && fs.statSync(resolvedOverride).isDirectory()
                ? path.join(resolvedOverride, "index.js")
                : resolvedOverride;
        if (!isRegularFile(candidatePath)) {
            throw new Error(
                `Could not locate Stratomicon's stratomicon-ui entrypoint at "${candidatePath}". ` +
                    "Check out akjir/stratomicon next to stratomicon-files or set STRATOMICON_UI_PATH."
            );
        }
        return candidatePath;
    }

    const candidates = [];
    const sdkOverride = env.STRATOMICON_SDK_DIR?.trim() ?? "";
    if (sdkOverride.length > 0) {
        const resolvedSdk = path.resolve(sdkOverride);
        candidates.push(
            path.join(resolvedSdk, "stratomicon-ui", "index.js"),
            path.resolve(resolvedSdk, "..", "frontend", "stratomicon-ui", "index.js")
        );
    }

    candidates.push(path.resolve(repoRoot, "..", ...STRATOMICON_UI_RELATIVE_SEGMENTS));
    const primaryRoot = resolvePrimaryRootFromLinkedWorktree(repoRoot);
    if (primaryRoot) {
        candidates.push(path.resolve(primaryRoot, "..", ...STRATOMICON_UI_RELATIVE_SEGMENTS));
    }
    candidates.push(path.resolve(repoRoot, "..", "..", ...STRATOMICON_UI_RELATIVE_SEGMENTS));

    for (const candidatePath of candidates) {
        if (isRegularFile(candidatePath)) {
            return candidatePath;
        }
    }

    throw new Error(
        `Could not locate Stratomicon's stratomicon-ui entrypoint at "${candidates[0]}". ` +
            "Check out akjir/stratomicon next to stratomicon-files or set STRATOMICON_UI_PATH."
    );
}

/**
 * Dynamically imports Stratomicon's official Plugin Dev SDK test host when present, or returns `null`.
 * @returns {Promise<Record<string, any> | null>}
 */
export async function loadStratomiconPluginTestHost() {
    if (!STRATOMICON_SDK_TEST_HOST_PATH) {
        return null;
    }
    return import(pathToFileURL(STRATOMICON_SDK_TEST_HOST_PATH).href);
}

export const STRATOMICON_SDK_TEST_HOST_PATH = resolveStratomiconSdkTestHostPath();
export const STRATOMICON_UI_ENTRY_PATH = resolveStratomiconUiEntryPath();

const loadedModule = await import(pathToFileURL(STRATOMICON_UI_ENTRY_PATH).href);

if (!loadedModule?.STRATOMICON_UI || typeof loadedModule.STRATOMICON_UI !== "object") {
    throw new Error(
        `Module "${STRATOMICON_UI_ENTRY_PATH}" does not export STRATOMICON_UI.`
    );
}

/** @type {Readonly<StratomiconUiApi>} */
export const STRATOMICON_UI = loadedModule.STRATOMICON_UI;
