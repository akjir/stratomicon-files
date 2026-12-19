// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Resolves and imports Stratomicon's built-in `stratomicon-ui` package (`context.ui`)
 * for Node tests from `STRATOMICON_UI_PATH` or a sibling `../stratomicon` checkout.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_STRATOMICON_UI_ENTRY = path.resolve(
    REPOSITORY_ROOT,
    "..",
    "stratomicon",
    "frontend",
    "stratomicon-ui",
    "index.js"
);

/**
 * Resolves the filesystem path to Stratomicon's `frontend/stratomicon-ui/index.js` module.
 * @returns {string}
 */
function resolveStratomiconUiEntryPath() {
    const rawOverride = process.env.STRATOMICON_UI_PATH?.trim() ?? "";
    let candidatePath = DEFAULT_STRATOMICON_UI_ENTRY;
    if (rawOverride.length > 0) {
        const resolvedOverride = path.resolve(rawOverride);
        candidatePath =
            fs.existsSync(resolvedOverride) && fs.statSync(resolvedOverride).isDirectory()
                ? path.join(resolvedOverride, "index.js")
                : resolvedOverride;
    }
    if (!fs.existsSync(candidatePath) || !fs.statSync(candidatePath).isFile()) {
        throw new Error(
            `Could not locate Stratomicon's stratomicon-ui entrypoint at "${candidatePath}". ` +
                "Check out akjir/stratomicon next to stratomicon-files or set STRATOMICON_UI_PATH."
        );
    }
    return candidatePath;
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
