// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Resolves and imports Stratomicon's built-in `stratomicon-ui` package (`context.ui`)
 * for Node tests from `STRATOMICON_UI_PATH`, a sibling `../stratomicon` checkout,
 * or a linked worktree's primary checkout sibling.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const STRATOMICON_UI_RELATIVE_SEGMENTS = ["stratomicon", "frontend", "stratomicon-ui", "index.js"];

/**
 * Checks whether a filesystem path exists and refers to a regular file.
 * @param {string} targetPath
 * @returns {boolean}
 */
function isRegularFile(targetPath) {
    return fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
}

/**
 * Resolves the primary repository root when `repoRoot` is a linked Git worktree.
 * Returns `null` for standard checkouts or unreadable `.git` pointers.
 * @param {string} repoRoot
 * @returns {string | null}
 */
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

    const candidates = [path.resolve(repoRoot, "..", ...STRATOMICON_UI_RELATIVE_SEGMENTS)];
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

export const STRATOMICON_UI_ENTRY_PATH = resolveStratomiconUiEntryPath();

const loadedModule = await import(pathToFileURL(STRATOMICON_UI_ENTRY_PATH).href);

if (!loadedModule?.STRATOMICON_UI || typeof loadedModule.STRATOMICON_UI !== "object") {
    throw new Error(
        `Module "${STRATOMICON_UI_ENTRY_PATH}" does not export STRATOMICON_UI.`
    );
}

/** @type {Readonly<StratomiconUiApi>} */
export const STRATOMICON_UI = loadedModule.STRATOMICON_UI;
