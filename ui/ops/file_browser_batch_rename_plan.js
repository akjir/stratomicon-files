// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Pure zero-DOM batch multi-file rename specification defaults, validation, target filename
 * transformation (`Pattern`, `Prefix / suffix`, literal `Find & replace`), and sibling collision
 * diagnostics extracted from `file_browser_batch_rename.js`.
 */

import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
} from "../domain/file_browser_path_security.js";
import { extractBasename, normalizePathCompareKey } from "../domain/file_browser_paths.js";

const DRIVE_ROOT_PATTERN = /^[A-Za-z]:[\\/]?$/;
const INTEGER_PATTERN = /^-?\d+$/;
const MAX_INTEGER_INPUT_CHARS = 16;
const PATTERN_TOKENS = Object.freeze(["{name}", "{n}", "{ext}", "{parent}"]);

export const BATCH_RENAME_MODES = Object.freeze({
    AFFIX: "affix",
    PATTERN: "pattern",
    REPLACE: "replace",
});
export const CASE_TRANSFORMS = Object.freeze({
    KEEP: "keep",
    LOWER: "lower",
    UPPER: "upper",
});
const MAX_NUMBER_DIGITS = 8;
const MAX_NUMBER_START = 999_999;
const MAX_NUMBER_STEP = 10_000;
export const MAX_SPEC_TEXT_CHARS = 512;
export const NUMBER_PLACEMENTS = Object.freeze({
    NONE: "none",
    PREFIX: "prefix",
    SUFFIX: "suffix",
});

/**
 * Marks duplicate batch target names and collisions against existing non-selected siblings as errors.
 * @param {Array<import("./file_browser_batch_rename.js").BatchRenamePreviewItem>} items Planned items.
 * @param {Map<string, Map<string, Array<import("./file_browser_batch_rename.js").BatchRenamePreviewItem>>>} targetsByParent Target buckets per parent key.
 * @param {Map<string, Set<string>>} selectedSourcesByParent Selected source names per parent key.
 * @param {Map<string, Set<string>>} siblingsByParent Existing sibling names per parent key.
 * @param {"system" | "vault"} pathMode Active path mode.
 * @param {boolean} caseInsensitive Whether filename comparison folds case.
 * @param {ReadonlyMap<string, { parentKey: string, parentName: string }> | null} [parentInfoByDir] Optional memoized parent metadata cache.
 */
export function applyCollisionErrors(
    items,
    targetsByParent,
    selectedSourcesByParent,
    siblingsByParent,
    pathMode,
    caseInsensitive,
    parentInfoByDir = null
) {
    for (const bucketByTarget of targetsByParent.values()) {
        for (const collidingItems of bucketByTarget.values()) {
            if (collidingItems.length > 1) {
                for (const item of collidingItems) {
                    item.error = "Duplicate target name in batch.";
                    item.status = "error";
                }
            }
        }
    }

    for (const item of items) {
        if (item.status !== "changed") {
            continue;
        }
        const parentKey =
            parentInfoByDir?.get(item.parentDir)?.parentKey ??
            normalizePathCompareKey(item.parentDir, pathMode);
        const existingSiblings = siblingsByParent.get(parentKey);
        if (!existingSiblings || existingSiblings.size === 0) {
            continue;
        }
        const targetKey = toCompareKey(item.newName, caseInsensitive);
        const selectedSources = selectedSourcesByParent.get(parentKey);
        if (existingSiblings.has(targetKey) && !selectedSources?.has(targetKey)) {
            item.error = "A file or folder with this name already exists.";
            item.status = "error";
        }
    }
}

/**
 * Computes the transformed target filename for `entry` at sequence position `index` under `spec`.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {number} index Zero-based selection index.
 * @param {string} parentDir Parent directory path.
 * @param {BatchRenameSpec} spec Normalized rename specification.
 * @param {string | null} [precomputedParentName] Optional memoized `{parent}` token name.
 * @returns {string}
 */
export function computeTargetName(entry, index, parentDir, spec, precomputedParentName = null) {
    const { extension, stem } = splitEntryName(entry);
    const counter = String(spec.start + index * spec.step).padStart(spec.digits, "0");
    const parentName =
        typeof precomputedParentName === "string" ? precomputedParentName : resolveParentTokenName(parentDir);

    if (spec.mode === BATCH_RENAME_MODES.PATTERN) {
        const rendered = replacePatternTokens(spec.pattern, {
            ext: extension,
            n: counter,
            name: stem,
            parent: parentName,
        });
        const transformed = applyCaseTransform(rendered.text, spec.caseTransform);
        return spec.keepExtension && !entry.isDir && extension.length > 0 && !rendered.usedExt
            ? `${transformed}.${extension}`
            : transformed;
    }

    const baseText = spec.keepExtension && !entry.isDir ? stem : entry.name;
    let combined = baseText;
    if (spec.mode === BATCH_RENAME_MODES.AFFIX) {
        combined = `${spec.prefix}${baseText}${spec.suffix}`;
        if (spec.numberPlacement === NUMBER_PLACEMENTS.PREFIX) {
            combined = `${counter}${spec.numberSeparator}${combined}`;
        } else if (spec.numberPlacement === NUMBER_PLACEMENTS.SUFFIX) {
            combined = `${combined}${spec.numberSeparator}${counter}`;
        }
    } else {
        combined = replaceLiteralText(baseText, spec.findText, spec.replaceText, spec.matchCase, spec.replaceAll);
    }
    const transformed = applyCaseTransform(combined, spec.caseTransform);
    return spec.keepExtension && !entry.isDir && extension.length > 0
        ? `${transformed}.${extension}`
        : transformed;
}

/**
 * Returns a fresh default batch rename specification (`Pattern` mode, `{name}-{n}`, keeping extensions).
 * @returns {BatchRenameSpec}
 */
export function createDefaultBatchRenameSpec() {
    return {
        caseTransform: CASE_TRANSFORMS.KEEP,
        digits: 2,
        findText: "",
        keepExtension: true,
        matchCase: false,
        mode: BATCH_RENAME_MODES.PATTERN,
        numberPlacement: NUMBER_PLACEMENTS.NONE,
        numberSeparator: "-",
        pattern: "{name}-{n}",
        prefix: "",
        replaceAll: true,
        replaceText: "",
        start: 1,
        step: 1,
        suffix: "",
    };
}

/**
 * Formats a concise Sentence-case summary of invalid or colliding batch rename items.
 * @param {number} errorCount Error item count.
 * @returns {string}
 */
export function formatErrorSummary(errorCount) {
    return errorCount === 1
        ? "1 item has an invalid or colliding name."
        : `${errorCount} items have invalid or colliding names.`;
}

/**
 * Returns true when `fileName` has a non-empty stem ending in `.nom` (case-insensitive).
 * @param {string} fileName Candidate file name.
 * @returns {boolean}
 */
export function hasNomExtension(fileName) {
    return fileName.length > 4 && fileName.toLowerCase().endsWith(".nom");
}

/**
 * Normalizes and validates raw batch rename spec inputs with bounded integer and length checks.
 * @param {Partial<BatchRenameSpec> | null | undefined} rawSpec Raw user specification.
 * @returns {{ error: string | null, spec: BatchRenameSpec, textOverflowError: string | null }}
 */
export function normalizeAndValidateSpec(rawSpec) {
    const defaults = createDefaultBatchRenameSpec();
    const input = rawSpec && typeof rawSpec === "object" ? rawSpec : {};
    const mode =
        input.mode === BATCH_RENAME_MODES.AFFIX || input.mode === BATCH_RENAME_MODES.REPLACE
            ? input.mode
            : BATCH_RENAME_MODES.PATTERN;
    const caseTransform =
        input.caseTransform === CASE_TRANSFORMS.LOWER || input.caseTransform === CASE_TRANSFORMS.UPPER
            ? input.caseTransform
            : CASE_TRANSFORMS.KEEP;
    const numberPlacement =
        input.numberPlacement === NUMBER_PLACEMENTS.PREFIX || input.numberPlacement === NUMBER_PLACEMENTS.SUFFIX
            ? input.numberPlacement
            : NUMBER_PLACEMENTS.NONE;

    const startCheck = parseBoundedInteger(input.start, defaults.start, 0, MAX_NUMBER_START, "Start");
    const stepCheck = parseBoundedInteger(input.step, defaults.step, 1, MAX_NUMBER_STEP, "Step");
    const digitsCheck = parseBoundedInteger(input.digits, defaults.digits, 1, MAX_NUMBER_DIGITS, "Digits");
    const needsNumbering =
        mode === BATCH_RENAME_MODES.PATTERN ||
        (mode === BATCH_RENAME_MODES.AFFIX && numberPlacement !== NUMBER_PLACEMENTS.NONE);

    const findText = typeof input.findText === "string" ? input.findText : defaults.findText;
    const numberSeparator =
        typeof input.numberSeparator === "string" ? input.numberSeparator : defaults.numberSeparator;
    const pattern = typeof input.pattern === "string" ? input.pattern : defaults.pattern;
    const prefix = typeof input.prefix === "string" ? input.prefix : defaults.prefix;
    const replaceText = typeof input.replaceText === "string" ? input.replaceText : defaults.replaceText;
    const suffix = typeof input.suffix === "string" ? input.suffix : defaults.suffix;

    const textInputs = [findText, numberSeparator, pattern, prefix, replaceText, suffix];
    const textOverflowError = textInputs.some((value) => value.length > MAX_SPEC_TEXT_CHARS)
        ? `Input text cannot exceed ${MAX_SPEC_TEXT_CHARS} characters.`
        : null;

    return {
        error: needsNumbering ? (startCheck.error ?? stepCheck.error ?? digitsCheck.error) : null,
        spec: {
            caseTransform,
            digits: digitsCheck.value,
            findText,
            keepExtension: typeof input.keepExtension === "boolean" ? input.keepExtension : defaults.keepExtension,
            matchCase: typeof input.matchCase === "boolean" ? input.matchCase : defaults.matchCase,
            mode,
            numberPlacement,
            numberSeparator,
            pattern,
            prefix,
            replaceAll: typeof input.replaceAll === "boolean" ? input.replaceAll : defaults.replaceAll,
            replaceText,
            start: startCheck.value,
            step: stepCheck.value,
            suffix,
        },
        textOverflowError,
    };
}

/**
 * Normalizes a parent-directory -> sibling-names map using mode and case-folding comparison keys.
 * @param {ReadonlyMap<string, Iterable<string>> | null | undefined} rawMap Raw siblings map.
 * @param {"system" | "vault"} pathMode Active path mode.
 * @param {boolean} caseInsensitive Whether comparison folds case.
 * @returns {Map<string, Set<string>>}
 */
export function normalizeSiblingsIndex(rawMap, pathMode, caseInsensitive) {
    /** @type {Map<string, Set<string>>} */
    const normalized = new Map();
    if (!(rawMap instanceof Map)) {
        return normalized;
    }
    for (const [parentDir, names] of rawMap.entries()) {
        const parentKey = normalizePathCompareKey(parentDir, pathMode);
        let bucket = normalized.get(parentKey);
        if (!bucket) {
            bucket = new Set();
            normalized.set(parentKey, bucket);
        }
        if (names && typeof names[Symbol.iterator] === "function") {
            for (const name of names) {
                if (typeof name === "string" && name.length > 0) {
                    bucket.add(toCompareKey(name, caseInsensitive));
                }
            }
        }
    }
    return normalized;
}

/**
 * Extracts the `{parent}` token name for `parentDir`, returning `""` for root directories.
 * @param {string} parentDir Parent directory path.
 * @returns {string}
 */
export function resolveParentTokenName(parentDir) {
    if (typeof parentDir !== "string" || parentDir.length === 0 || parentDir === "/" || DRIVE_ROOT_PATTERN.test(parentDir)) {
        return "";
    }
    const base = extractBasename(parentDir);
    return base === "/" || DRIVE_ROOT_PATTERN.test(base) ? "" : base;
}

/**
 * Converts `name` into its case-folded or exact comparison key.
 * @param {string} name Entry name.
 * @param {boolean} caseInsensitive Whether to fold case.
 * @returns {string}
 */
export function toCompareKey(name, caseInsensitive) {
    return caseInsensitive ? name.toLowerCase() : name;
}

/**
 * Validates one candidate renamed target path against trash, root, segment, and Vault `.nom` guards.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Source entry.
 * @param {string | null} rawParentDir Resolved parent directory or `null` for root.
 * @param {string} newName Candidate target name.
 * @param {string} newPath Candidate joined target path.
 * @param {"system" | "vault"} pathMode Active path mode.
 * @returns {string | null}
 */
export function validateEntryTarget(entry, rawParentDir, newName, newPath, pathMode) {
    if (entry.trashId !== null && entry.trashId !== undefined) {
        return "Cannot rename items in Trash.";
    }
    if (rawParentDir === null) {
        return "Cannot rename a root folder.";
    }
    if (newName.length === 0) {
        return "Name cannot be empty.";
    }
    if (!isSafeSingleSegment(newName)) {
        return "Name contains invalid characters or exceeds 255 bytes.";
    }
    if (pathMode === "vault") {
        if (!isSafeVaultRelativePath(newPath)) {
            return "Path exceeds Vault limits or uses a restricted name.";
        }
        if (!entry.isDir && hasNomExtension(entry.name) !== hasNomExtension(newName)) {
            return "Cannot change .nom file extension in Vault mode.";
        }
    } else if (!isSafeSystemPath(newPath)) {
        return "Path exceeds system path length limits.";
    }
    return null;
}

function applyCaseTransform(text, caseTransform) {
    if (caseTransform === CASE_TRANSFORMS.LOWER) {
        return text.toLowerCase();
    }
    if (caseTransform === CASE_TRANSFORMS.UPPER) {
        return text.toUpperCase();
    }
    return text;
}

function parseBoundedInteger(rawValue, fallback, min, max, label) {
    if (rawValue === undefined) {
        return { error: null, value: fallback };
    }
    let parsed = Number.NaN;
    if (typeof rawValue === "number") {
        parsed = rawValue;
    } else if (typeof rawValue === "string") {
        const trimmed = rawValue.trim();
        if (trimmed.length > 0 && trimmed.length <= MAX_INTEGER_INPUT_CHARS && INTEGER_PATTERN.test(trimmed)) {
            parsed = Number.parseInt(trimmed, 10);
        }
    }
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
        return { error: `${label} must be an integer from ${min} to ${max}.`, value: fallback };
    }
    return { error: null, value: parsed };
}

/**
 * Replaces literal occurrences of `findText` with `replaceText` without compiling user RegExp (`P-NO-REDOS`),
 * preserving Unicode code-point boundaries during case-insensitive matching.
 * @param {string} source Source text.
 * @param {string} findText Literal search text.
 * @param {string} replaceText Literal replacement text.
 * @param {boolean} matchCase Whether matching is case-sensitive.
 * @param {boolean} replaceAll Whether to replace every match or only the first match.
 * @returns {string}
 */
function replaceLiteralText(source, findText, replaceText, matchCase, replaceAll) {
    if (findText.length === 0 || source.length === 0) {
        return source;
    }
    if (matchCase) {
        if (replaceAll) {
            return source.split(findText).join(replaceText);
        }
        const matchIndex = source.indexOf(findText);
        return matchIndex < 0
            ? source
            : `${source.slice(0, matchIndex)}${replaceText}${source.slice(matchIndex + findText.length)}`;
    }

    const lowerFind = findText.toLowerCase();
    const rawLower = source.toLowerCase();
    if (rawLower.length === source.length) {
        let matchPos = rawLower.indexOf(lowerFind);
        if (matchPos < 0) {
            return source;
        }
        if (!replaceAll) {
            return `${source.slice(0, matchPos)}${replaceText}${source.slice(matchPos + lowerFind.length)}`;
        }
        let sourceCursor = 0;
        let result = "";
        while (matchPos >= 0) {
            result += `${source.slice(sourceCursor, matchPos)}${replaceText}`;
            sourceCursor = matchPos + lowerFind.length;
            matchPos = rawLower.indexOf(lowerFind, sourceCursor);
        }
        return `${result}${source.slice(sourceCursor)}`;
    }

    /** @type {Array<string>} */
    const lowerParts = [];
    /** @type {Array<number>} */
    const origStarts = [];
    /** @type {Array<number>} */
    const origEnds = [];
    for (let index = 0; index < source.length; ) {
        const codePoint = source.codePointAt(index) ?? 0;
        const charLen = codePoint > 0xffff ? 2 : 1;
        const folded = source.slice(index, index + charLen).toLowerCase();
        lowerParts.push(folded);
        for (let unit = 0; unit < folded.length; unit += 1) {
            origStarts.push(index);
            origEnds.push(index + charLen);
        }
        index += charLen;
    }
    const lowerSource = lowerParts.join("");
    let searchFrom = 0;
    let sourceCursor = 0;
    let result = "";
    let replacedAny = false;

    while (searchFrom <= lowerSource.length - lowerFind.length) {
        const matchPos = lowerSource.indexOf(lowerFind, searchFrom);
        if (matchPos < 0) {
            break;
        }
        const matchEnd = matchPos + lowerFind.length;
        const alignedStart = matchPos === 0 || origStarts[matchPos] !== origStarts[matchPos - 1];
        const alignedEnd = matchEnd === lowerSource.length || origStarts[matchEnd] !== origStarts[matchEnd - 1];
        if (!alignedStart || !alignedEnd) {
            searchFrom = matchPos + 1;
            continue;
        }
        result += `${source.slice(sourceCursor, origStarts[matchPos])}${replaceText}`;
        sourceCursor = origEnds[matchEnd - 1];
        searchFrom = matchEnd;
        replacedAny = true;
        if (!replaceAll) {
            break;
        }
    }

    return replacedAny ? `${result}${source.slice(sourceCursor)}` : source;
}

/**
 * Performs single-pass left-to-right token substitution for `{name}`, `{n}`, `{ext}`, and `{parent}`
 * so literal braces inside filenames are never double-expanded.
 * @param {string} template Pattern template string.
 * @param {{ ext: string, n: string, name: string, parent: string }} values Token values.
 * @returns {{ text: string, usedExt: boolean }}
 */
function replacePatternTokens(template, values) {
    let result = "";
    let usedExt = false;

    for (let index = 0; index < template.length; ) {
        if (template[index] === "{") {
            let matchedToken = null;
            for (const token of PATTERN_TOKENS) {
                if (template.startsWith(token, index)) {
                    matchedToken = token;
                    break;
                }
            }
            if (matchedToken !== null) {
                if (matchedToken === "{name}") {
                    result += values.name;
                } else if (matchedToken === "{n}") {
                    result += values.n;
                } else if (matchedToken === "{ext}") {
                    result += values.ext;
                    usedExt = true;
                } else if (matchedToken === "{parent}") {
                    result += values.parent;
                }
                index += matchedToken.length;
                continue;
            }
        }
        result += template[index];
        index += 1;
    }

    return { text: result, usedExt };
}

function splitEntryName(entry) {
    const name = entry.name;
    if (entry.isDir) {
        return { extension: "", stem: name };
    }
    const dotIndex = name.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === name.length - 1) {
        return { extension: "", stem: name };
    }
    return { extension: name.slice(dotIndex + 1), stem: name.slice(0, dotIndex) };
}

/**
 * @typedef {{
 *   caseTransform: "keep" | "lower" | "upper",
 *   digits: number,
 *   findText: string,
 *   keepExtension: boolean,
 *   matchCase: boolean,
 *   mode: "affix" | "pattern" | "replace",
 *   numberPlacement: "none" | "prefix" | "suffix",
 *   numberSeparator: string,
 *   pattern: string,
 *   prefix: string,
 *   replaceAll: boolean,
 *   replaceText: string,
 *   start: number,
 *   step: number,
 *   suffix: string,
 * }} BatchRenameSpec
 */
