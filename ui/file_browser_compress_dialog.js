// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM Compress archive dialog and pure archive format/filename helpers
 * supporting `.zip` and `.tar.gz` archives via `context.ui` (`stratomicon-ui`).
 */

import { isSafeSingleSegment } from "./file_browser_model.js";
import {
    exceedsUtf8ByteLimit,
    MAX_SEGMENT_BYTES,
    TRAILING_DOTS_AND_SPACES_PATTERN,
} from "./file_browser_path_security.js";
import { EMPTY_STRING_SET, getExplorerStyleScope } from "./file_browser_ui_helpers.js";

const ARCHIVE_EXTENSION_TAR_GZ = ".tar.gz";
const ARCHIVE_EXTENSION_TGZ = ".tgz";
const ARCHIVE_EXTENSION_ZIP = ".zip";
const ARCHIVE_FORMAT_SELECT_OPTIONS = Object.freeze([
    Object.freeze({ label: "ZIP (.zip)", value: "zip" }),
    Object.freeze({ label: "TAR.GZ (.tar.gz)", value: "tar.gz" }),
]);
const BARE_ARCHIVE_EXTENSIONS = Object.freeze(
    new Set([ARCHIVE_EXTENSION_TAR_GZ, ARCHIVE_EXTENSION_TGZ, ARCHIVE_EXTENSION_ZIP])
);
const DEFAULT_ARCHIVE_STEM = "archive";
const KNOWN_ARCHIVE_SUFFIXES = Object.freeze([
    ARCHIVE_EXTENSION_TAR_GZ,
    ARCHIVE_EXTENSION_TGZ,
    ARCHIVE_EXTENSION_ZIP,
]);

export const ARCHIVE_FORMAT_OPTIONS = Object.freeze([
    Object.freeze({
        extension: ARCHIVE_EXTENSION_ZIP,
        format: /** @type {"zip"} */ ("zip"),
        label: "ZIP (.zip)",
    }),
    Object.freeze({
        extension: ARCHIVE_EXTENSION_TAR_GZ,
        format: /** @type {"tar.gz"} */ ("tar.gz"),
        label: "TAR.GZ (.tar.gz)",
    }),
]);
export const DEFAULT_ARCHIVE_FORMAT = /** @type {"zip"} */ ("zip");

/**
 * Builds the default archive filename for `entries` and `format`, clamped safely within `255` UTF-8 bytes.
 * @param {ReadonlyArray<{ name?: string }>} entries Selected entries to compress.
 * @param {ArchiveFormatId} [format] Target archive format.
 * @returns {string}
 */
export function buildDefaultArchiveName(entries, format = DEFAULT_ARCHIVE_FORMAT) {
    const safeFormat = normalizeArchiveFormat(format);
    const extension = getArchiveExtensionForFormat(safeFormat);
    const rawStem =
        Array.isArray(entries) && typeof entries[0]?.name === "string" ? entries[0].name.trim() : "";
    const baseStem = rawStem.length > 0 ? rawStem : DEFAULT_ARCHIVE_STEM;
    return buildBoundedArchiveName(baseStem, extension);
}

/**
 * Appends the canonical extension for `format` when `fileName` does not already end with a matching suffix.
 * Preserves `.tgz` when `format` is `"tar.gz"`.
 * @param {string} fileName Trimmed candidate filename.
 * @param {ArchiveFormatId} format Selected archive format.
 * @returns {string}
 */
export function ensureArchiveExtension(fileName, format) {
    const safeFormat = normalizeArchiveFormat(format);
    const trimmed = String(fileName ?? "").trim();
    if (trimmed.length === 0) {
        return "";
    }
    if (safeFormat === "tar.gz") {
        if (hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_TAR_GZ) || hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_TGZ)) {
            return trimmed;
        }
        return `${trimmed}${ARCHIVE_EXTENSION_TAR_GZ}`;
    }
    if (hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_ZIP)) {
        return trimmed;
    }
    return `${trimmed}${ARCHIVE_EXTENSION_ZIP}`;
}

/**
 * Infers the archive format from a filename ending with a recognized archive suffix and non-empty stem.
 * @param {unknown} fileName Candidate filename.
 * @returns {ArchiveFormatId | null}
 */
export function inferArchiveFormatFromName(fileName) {
    if (typeof fileName !== "string") {
        return null;
    }
    const trimmed = fileName.trim();
    if (hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_TAR_GZ) || hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_TGZ)) {
        return "tar.gz";
    }
    if (hasAsciiSuffix(trimmed, ARCHIVE_EXTENSION_ZIP)) {
        return "zip";
    }
    return null;
}

/**
 * Returns true when `value` is a canonical supported archive format identifier (`"zip"` or `"tar.gz"`).
 * @param {unknown} value Candidate format token.
 * @returns {value is ArchiveFormatId}
 */
export function isSupportedArchiveFormat(value) {
    return value === "zip" || value === "tar.gz";
}

/**
 * Normalizes an archive format token (`"zip"`, `"tar.gz"`, `"tgz"`) to a canonical `ArchiveFormatId`.
 * @param {unknown} rawFormat Candidate format token.
 * @param {ArchiveFormatId} [fallback] Fallback format when unrecognized.
 * @returns {ArchiveFormatId}
 */
export function normalizeArchiveFormat(rawFormat, fallback = DEFAULT_ARCHIVE_FORMAT) {
    if (typeof rawFormat === "string") {
        const cleaned = rawFormat.trim().toLowerCase();
        if (cleaned === "zip") {
            return "zip";
        }
        if (cleaned === "tar.gz" || cleaned === "tgz") {
            return "tar.gz";
        }
    }
    return fallback;
}

/**
 * Opens the safe-DOM Compress selection modal with archive filename input and `.zip`/`.tar.gz` selector.
 * Resolves `{ archiveName, format }` on confirmation or `null` on cancellation, dismissal, or abort.
 * @param {CompressDialogOptions} options Modal dependencies and initial values.
 * @returns {Promise<{ archiveName: string, format: ArchiveFormatId } | null>}
 */
export function promptCompressArchive(options) {
    const {
        caseInsensitive = false,
        defaultFormat = DEFAULT_ARCHIVE_FORMAT,
        documentObject,
        entries,
        existingNames = EMPTY_STRING_SET,
        lifecycleSignal,
        overlays,
        ui,
    } = options;
    if (lifecycleSignal?.aborted || typeof overlays?.showCustomModal !== "function") {
        return Promise.resolve(null);
    }

    const initialFormat = normalizeArchiveFormat(defaultFormat);
    const initialName = buildDefaultArchiveName(entries, initialFormat);
    const scope = getExplorerStyleScope(ui);

    return new Promise((resolve) => {
        let settled = false;
        const finish = (outcome) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(outcome);
        };

        let bodyMounted = false;
        let pendingClose = false;
        /** @type {(() => void) | null} */
        let closeDialog = null;
        /** @type {HTMLInputElement | null} */
        let nameInputRef = null;

        const requestClose = () => {
            if (closeDialog !== null) {
                closeDialog();
            } else {
                pendingClose = true;
            }
        };

        const handle = overlays.showCustomModal({
            body(container) {
                bodyMounted = true;
                const refs = buildCompressDialogContent({
                    caseInsensitive,
                    documentObject,
                    existingNames,
                    initialFormat,
                    initialName,
                    lifecycleSignal,
                    onCancel: () => {
                        finish(null);
                        requestClose();
                    },
                    onConfirm: (outcome) => {
                        finish(outcome);
                        requestClose();
                    },
                    scope,
                    ui,
                });
                nameInputRef = refs.nameInput;
                container.replaceChildren(refs.root);
                return () => {
                    refs.cleanup();
                    finish(null);
                };
            },
            title: "Compress selection",
            width: "sm",
        });

        closeDialog = () => handle.close();
        if (pendingClose) {
            pendingClose = false;
            closeDialog();
            return;
        }
        if (!bodyMounted) {
            finish(null);
            return;
        }
        const focusInput = /** @type {HTMLInputElement | null} */ (nameInputRef);
        if (focusInput && typeof focusInput.focus === "function") {
            focusInput.focus();
        }
        if (focusInput) {
            selectArchiveNameStem(focusInput);
        }
    });
}

/**
 * Replaces a recognized trailing archive suffix (`.zip`, `.tar.gz`, `.tgz`) with `nextFormat`'s
 * extension, or appends it when a non-empty stem has no archive suffix. Leaves empty or bare
 * extension values untouched.
 * @param {unknown} fileName Current archive filename input value.
 * @param {ArchiveFormatId} nextFormat Newly selected format.
 * @returns {string}
 */
export function replaceArchiveExtension(fileName, nextFormat) {
    const trimmed = String(fileName ?? "").trim();
    if (trimmed.length === 0 || isBareArchiveExtension(trimmed)) {
        return trimmed;
    }
    const nextExtension = getArchiveExtensionForFormat(normalizeArchiveFormat(nextFormat));
    const stem = stripKnownArchiveSuffix(trimmed);
    return `${stem}${nextExtension}`;
}

/**
 * Selects the archive filename stem before a trailing `.tar.gz`, `.tgz`, or `.zip` suffix,
 * or selects the entire input value when no recognized archive suffix is present.
 * @param {HTMLInputElement} input Archive name input element.
 */
export function selectArchiveNameStem(input) {
    const value = typeof input?.value === "string" ? input.value : "";
    if (typeof input?.setSelectionRange === "function") {
        for (const suffix of KNOWN_ARCHIVE_SUFFIXES) {
            if (hasAsciiSuffix(value, suffix)) {
                input.setSelectionRange(0, value.length - suffix.length);
                return;
            }
        }
    }
    if (typeof input?.select === "function") {
        input.select();
    }
}

/**
 * Validates raw user archive input and selected format against segment safety, UTF-8 byte bounds,
 * bare archive extensions, and optional sibling collisions.
 * @param {unknown} rawName Raw archive filename text.
 * @param {unknown} rawFormat Selected format token.
 * @param {ReadonlySet<string>} [existingNames] Direct sibling entry names in the target folder.
 * @param {boolean} [caseInsensitive] Whether sibling names compare case-insensitively.
 * @returns {{ archiveName: string | null, error: string | null, format: ArchiveFormatId }}
 */
export function validateCompressCandidate(
    rawName,
    rawFormat,
    existingNames = EMPTY_STRING_SET,
    caseInsensitive = false
) {
    const format = normalizeArchiveFormat(rawFormat);
    const trimmed = typeof rawName === "string" ? rawName.trim() : "";
    if (!isSafeSingleSegment(trimmed) || isBareArchiveExtension(trimmed)) {
        return { archiveName: null, error: "Enter a valid archive filename.", format };
    }
    const archiveName = ensureArchiveExtension(trimmed, format);
    if (!isSafeSingleSegment(archiveName)) {
        return { archiveName: null, error: "Enter a valid archive filename.", format };
    }
    const lookupKey = caseInsensitive ? archiveName.toLowerCase() : archiveName;
    if (existingNames.has(lookupKey)) {
        return { archiveName: null, error: `"${archiveName}" already exists in this folder.`, format };
    }
    return { archiveName, error: null, format };
}

/**
 * Clamps `stem` on a UTF-8 scalar boundary so `stem + extension` fits within `MAX_SEGMENT_BYTES`.
 * @param {string} stem Base archive stem.
 * @param {string} extension Canonical archive suffix (`.zip` or `.tar.gz`).
 * @returns {string}
 */
function buildBoundedArchiveName(stem, extension) {
    if (!exceedsUtf8ByteLimit(`${stem}${extension}`, MAX_SEGMENT_BYTES)) {
        return `${stem}${extension}`;
    }
    const maxStemBytes = MAX_SEGMENT_BYTES - extension.length;
    const clampedStem = truncateUtf8Scalars(stem, maxStemBytes).replace(TRAILING_DOTS_AND_SPACES_PATTERN, "");
    const safeStem = clampedStem.length > 0 ? clampedStem : DEFAULT_ARCHIVE_STEM;
    return `${safeStem}${extension}`;
}

/**
 * Builds the safe-DOM Compress dialog form, wires synchronized filename/format controls,
 * and binds modal-scoped listeners cleaned up on dismiss or lifecycle abort.
 * @param {CompressDialogContentOptions} options Form builder dependencies.
 * @returns {{ cleanup: () => void, nameInput: HTMLInputElement, root: HTMLElement }}
 */
function buildCompressDialogContent(options) {
    const {
        caseInsensitive,
        documentObject,
        existingNames,
        initialFormat,
        initialName,
        lifecycleSignal,
        onCancel,
        onConfirm,
        scope,
        ui,
    } = options;
    const modalAbort = new AbortController();
    const root = ui.dom.createElement(documentObject, "form", {
        attrs: { "data-sf-compress-dialog": "true", novalidate: "" },
        className: scope.className("compress-dialog"),
    });

    const nameInput = ui.components.createInput(documentObject, {
        ariaLabel: "Archive name",
        attrs: { "data-sf-compress-name": "true" },
        className: "skit-prompt-input",
        mono: true,
        signal: modalAbort.signal,
        value: initialName,
    });
    const nameField = ui.components.createField(documentObject, {
        control: nameInput,
        label: "Archive name",
    });

    const formatSelect = ui.components.createSelect(documentObject, {
        ariaLabel: "Format",
        attrs: { "data-sf-compress-format": "true" },
        className: scope.className("compress-format-select"),
        options: ARCHIVE_FORMAT_SELECT_OPTIONS,
        signal: modalAbort.signal,
        value: initialFormat,
    });
    const formatField = ui.components.createField(documentObject, {
        control: formatSelect,
        label: "Format",
    });

    const submit = () => {
        const result = validateCompressCandidate(
            nameInput.value,
            formatSelect.value,
            existingNames,
            caseInsensitive
        );
        if (result.error !== null || result.archiveName === null) {
            nameField.setError(result.error ?? "Enter a valid archive filename.");
            if (typeof nameInput.focus === "function") {
                nameInput.focus();
            }
            return;
        }
        nameField.setError(null);
        onConfirm({ archiveName: result.archiveName, format: result.format });
    };

    nameInput.addEventListener(
        "input",
        () => {
            nameField.setError(null);
            const inferredFormat = inferArchiveFormatFromName(nameInput.value);
            if (inferredFormat !== null && formatSelect.value !== inferredFormat) {
                formatSelect.value = inferredFormat;
            }
        },
        { signal: modalAbort.signal }
    );
    nameInput.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                submit();
            }
        },
        { signal: modalAbort.signal }
    );
    formatSelect.addEventListener(
        "change",
        () => {
            nameField.setError(null);
            const nextFormat = normalizeArchiveFormat(formatSelect.value);
            nameInput.value = replaceArchiveExtension(nameInput.value, nextFormat);
        },
        { signal: modalAbort.signal }
    );
    root.addEventListener(
        "submit",
        (event) => {
            event.preventDefault();
            submit();
        },
        { signal: modalAbort.signal }
    );

    if (typeof lifecycleSignal?.addEventListener === "function") {
        lifecycleSignal.addEventListener("abort", onCancel, { once: true, signal: modalAbort.signal });
    }

    const actions = ui.dom.createElement(documentObject, "div", { className: "skit-dialog-actions" });
    const cancelButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-compress-cancel": "true" },
        label: "Cancel",
        onClick: onCancel,
        signal: modalAbort.signal,
        variant: "default",
    });
    const confirmButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-compress-confirm": "true" },
        label: "Compress",
        onClick: submit,
        signal: modalAbort.signal,
        variant: "solid",
    });
    actions.append(cancelButton, confirmButton);
    root.append(nameField.root, formatField.root, actions);

    return {
        cleanup: () => modalAbort.abort(),
        nameInput,
        root,
    };
}

/**
 * Returns the canonical filename extension for a supported `ArchiveFormatId`.
 * @param {ArchiveFormatId} format Normalized archive format.
 * @returns {".tar.gz" | ".zip"}
 */
function getArchiveExtensionForFormat(format) {
    return format === "tar.gz" ? ARCHIVE_EXTENSION_TAR_GZ : ARCHIVE_EXTENSION_ZIP;
}

/**
 * Checks whether `text` ends with pure-ASCII `lowerSuffix` preceded by a non-empty stem,
 * avoiding UTF-16 length shifts caused by lowercasing non-ASCII characters earlier in `text`.
 * @param {string} text Candidate filename.
 * @param {string} lowerSuffix Lowercase pure-ASCII suffix (for example `".tar.gz"`).
 * @returns {boolean}
 */
function hasAsciiSuffix(text, lowerSuffix) {
    return (
        text.length > lowerSuffix.length &&
        text.slice(text.length - lowerSuffix.length).toLowerCase() === lowerSuffix
    );
}

/**
 * Returns true when `trimmed` equals a bare archive extension (`".zip"`, `".tar.gz"`, `".tgz"`)
 * with no preceding filename stem.
 * @param {string} trimmed Trimmed filename candidate.
 * @returns {boolean}
 */
function isBareArchiveExtension(trimmed) {
    return trimmed.length <= ARCHIVE_EXTENSION_TAR_GZ.length && BARE_ARCHIVE_EXTENSIONS.has(trimmed.toLowerCase());
}

/**
 * Strips a recognized trailing archive suffix when preceded by a non-empty stem.
 * @param {string} trimmed Trimmed archive filename.
 * @returns {string}
 */
function stripKnownArchiveSuffix(trimmed) {
    for (const suffix of KNOWN_ARCHIVE_SUFFIXES) {
        if (hasAsciiSuffix(trimmed, suffix)) {
            return trimmed.slice(0, trimmed.length - suffix.length);
        }
    }
    return trimmed;
}

/**
 * Truncates `text` to at most `maxBytes` UTF-8 bytes without splitting surrogate pairs.
 * @param {string} text Source string.
 * @param {number} maxBytes Maximum UTF-8 byte budget.
 * @returns {string}
 */
function truncateUtf8Scalars(text, maxBytes) {
    let usedBytes = 0;
    let endIndex = 0;
    for (let index = 0; index < text.length; ) {
        const codePoint = text.codePointAt(index) ?? 0;
        const unitLength = codePoint > 0xffff ? 2 : 1;
        const byteLength = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
        if (usedBytes + byteLength > maxBytes) {
            break;
        }
        usedBytes += byteLength;
        index += unitLength;
        endIndex = index;
    }
    return text.slice(0, endIndex);
}

/**
 * @typedef {"tar.gz" | "zip"} ArchiveFormatId
 */

/**
 * @typedef {{
 *   caseInsensitive: boolean,
 *   documentObject: Document,
 *   existingNames: ReadonlySet<string>,
 *   initialFormat: ArchiveFormatId,
 *   initialName: string,
 *   lifecycleSignal?: AbortSignal,
 *   onCancel: () => void,
 *   onConfirm: (outcome: { archiveName: string, format: ArchiveFormatId }) => void,
 *   scope: Readonly<UiStyleScope>,
 *   ui: Readonly<StratomiconUiApi>,
 * }} CompressDialogContentOptions
 */

/**
 * @typedef {{
 *   caseInsensitive?: boolean,
 *   defaultFormat?: ArchiveFormatId,
 *   documentObject: Document,
 *   entries: ReadonlyArray<{ name?: string }>,
 *   existingNames?: ReadonlySet<string>,
 *   lifecycleSignal?: AbortSignal,
 *   overlays: UiOverlayService,
 *   ui: Readonly<StratomiconUiApi>,
 * }} CompressDialogOptions
 */
