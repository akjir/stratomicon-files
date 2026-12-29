// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Layer-0 path and Unicode security validators, UTF-8 byte/scalar bounds,
 * and control/BiDi sanitization for `stratomicon-files`.
 */

const FILE_URI_LOCAL_PREFIX = "file:///";
const FILE_URI_SCHEME_PREFIX = "file:";
const INTERNAL_METADATA_DIR = ".stratomicon";
const MAX_PATH_BYTES = 256;
const MAX_PATH_SEGMENTS = 32;
const MAX_SYSTEM_PATH_BYTES = 4096;
const POSIX_ROOT_ONLY_PATTERN = /^\/+$/;
const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
const TRAILING_WHITESPACE_PATTERN = /\s$/;
const WINDOWS_DRIVE_COLON_PATTERN = /^[A-Za-z]:/;
const WINDOWS_DRIVE_ROOT_TRAILING_PATTERN = /^[A-Za-z]:[\\/]+$/;
const WINDOWS_FILE_URI_BARE_DRIVE_PATTERN = /^\/[A-Za-z]:$/;
const WINDOWS_FILE_URI_DRIVE_PATTERN = /^\/[A-Za-z]:[\\/]/;
const WINDOWS_ILLEGAL_CHARS_PATTERN = /[<>:"|?*]/;
const WINDOWS_RESERVED_DEVICE_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export const LEADING_DOUBLE_SEPARATOR_PATTERN = /^[\\/]{2}/;
export const MAX_SEGMENT_BYTES = 255;
export const TRAILING_DOTS_AND_SPACES_PATTERN = /[\s.]+$/;
export const UTF8_DECODER_FATAL = new TextDecoder("utf-8", { fatal: true });
export const UTF8_ENCODER = new TextEncoder();
export const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;

/**
 * Checks whether `text` exceeds `maxBytes` when UTF-8 encoded without allocating on obvious bounds.
 * @param {string} text Candidate string.
 * @param {number} maxBytes Maximum inclusive UTF-8 byte count.
 * @returns {boolean}
 */
export function exceedsUtf8ByteLimit(text, maxBytes) {
    if (text.length > maxBytes) {
        return true;
    }
    return text.length * 3 > maxBytes && UTF8_ENCODER.encode(text).length > maxBytes;
}

/**
 * Returns true when `candidate` is a valid cross-platform single filename or folder name segment (`<= 255` UTF-8 bytes).
 * @param {unknown} candidate Raw segment text.
 * @returns {boolean}
 */
export function isSafeSingleSegment(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("/")) {
        return false;
    }
    if (hasUnpairedSurrogate(candidate) || exceedsUtf8ByteLimit(candidate, MAX_SEGMENT_BYTES)) {
        return false;
    }
    return !WINDOWS_ILLEGAL_CHARS_PATTERN.test(candidate) && isSafeVaultRelativePath(candidate);
}

/**
 * Validates a desktop Windows or Linux absolute path (or `~` home shorthand) free of traversal,
 * UNC, ADS, NUL, lone surrogates, and BiDi/control chars.
 * @param {unknown} candidate Candidate desktop path.
 * @returns {boolean}
 */
export function isSafeSystemPath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || hasUnpairedSurrogate(candidate)) {
        return false;
    }
    if (
        exceedsUtf8ByteLimit(candidate, MAX_SYSTEM_PATH_BYTES) ||
        candidate.trim() !== candidate ||
        LEADING_DOUBLE_SEPARATOR_PATTERN.test(candidate) ||
        hasForbiddenControlOrBidi(candidate)
    ) {
        return false;
    }
    const isPosix = candidate.startsWith("/") || isTildeShorthand(candidate);
    const isWindows = WINDOWS_DRIVE_PATTERN.test(candidate);
    if (!isPosix && !isWindows) {
        return false;
    }
    const remainder = isWindows ? candidate.slice(2) : candidate;
    return !(isWindows && remainder.includes(":")) && !remainder.split(/[\\/]/).filter(Boolean).some(isInvalidSystemSegment);
}

/**
 * Validates a clean vault-relative path free of traversal, controls, lone surrogates,
 * encoded slashes, reserved devices, oversized segments, and `.stratomicon`.
 * @param {unknown} candidate Candidate relative path.
 * @returns {boolean}
 */
export function isSafeVaultRelativePath(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0 || hasUnpairedSurrogate(candidate)) {
        return false;
    }
    if (
        exceedsUtf8ByteLimit(candidate, MAX_PATH_BYTES) ||
        candidate.trim() !== candidate ||
        candidate.startsWith("/") ||
        candidate.endsWith("/") ||
        hasUnsafeVaultPathCharacters(candidate)
    ) {
        return false;
    }
    return areVaultSegmentsSafe(candidate.split("/"));
}

/**
 * Validates a strict absolute desktop path (POSIX `/` or Windows drive root), rejecting `~` shorthands.
 * @param {unknown} candidate Candidate desktop path.
 * @returns {boolean}
 */
export function isStrictAbsoluteSystemPath(candidate) {
    return isSafeSystemPath(candidate) && !isTildeShorthand(candidate);
}

/**
 * Returns true when `candidate` is a home shorthand (`"~"`, `"~/..."`, or `"~\\..."`).
 * @param {unknown} candidate Raw path string.
 * @returns {boolean}
 */
export function isTildeShorthand(candidate) {
    return (
        typeof candidate === "string" &&
        (candidate === "~" || candidate.startsWith("~/") || candidate.startsWith("~\\"))
    );
}

/**
 * Returns true when `text` is a well-formed Unicode string with at most `maxScalars` scalar values.
 * @param {unknown} text Candidate string.
 * @param {number} maxScalars Maximum inclusive Unicode scalar count.
 * @returns {boolean}
 */
export function isWithinScalarLimit(text, maxScalars) {
    if (typeof text !== "string" || typeof maxScalars !== "number" || !Number.isFinite(maxScalars) || maxScalars < 0) {
        return false;
    }
    const scalarCount = text.length <= maxScalars * 2 ? countUnicodeScalars(text) : -1;
    return scalarCount >= 0 && scalarCount <= maxScalars;
}

/**
 * Measures the exact UTF-8 byte length of `text` in `O(n)` without allocating a `Uint8Array`.
 * @param {string} text Candidate string.
 * @returns {number}
 */
export function measureUtf8ByteLength(text) {
    if (typeof text !== "string" || text.length === 0) {
        return 0;
    }
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
            const nextCode = text.charCodeAt(index + 1);
            if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/**
 * Decodes a `file:///...` URI into a validated local OS path string, rejecting non-empty hosts,
 * UNC or mixed-separator prefixes, bare Windows drives, raw spaces, malformed `%XX` escapes,
 * NUL bytes, invalid UTF-8, traversal (`..` / `.`), ADS `:`, and control/`BiDi` scalars.
 * @param {unknown} rawUri Candidate `file:///` URI string.
 * @returns {string | null}
 */
export function normalizeFileUriToLocalPath(rawUri) {
    if (
        typeof rawUri !== "string" ||
        rawUri.length === 0 ||
        rawUri.trim() !== rawUri ||
        exceedsUtf8ByteLimit(rawUri, MAX_SYSTEM_PATH_BYTES) ||
        hasUnpairedSurrogate(rawUri) ||
        !rawUri.startsWith(FILE_URI_LOCAL_PREFIX)
    ) {
        return null;
    }
    const encodedPath = rawUri.slice("file://".length);
    if (
        encodedPath.length === 0 ||
        encodedPath.includes(" ") ||
        hasForbiddenControlOrBidi(encodedPath) ||
        LEADING_DOUBLE_SEPARATOR_PATTERN.test(encodedPath)
    ) {
        return null;
    }
    const decoded = decodePercentUtf8Strict(encodedPath);
    if (
        decoded === null ||
        decoded.length === 0 ||
        exceedsUtf8ByteLimit(decoded, MAX_SYSTEM_PATH_BYTES) ||
        decoded.trim() !== decoded ||
        hasUnpairedSurrogate(decoded) ||
        hasForbiddenControlOrBidi(decoded) ||
        WINDOWS_FILE_URI_BARE_DRIVE_PATTERN.test(decoded)
    ) {
        return null;
    }
    const normalized = WINDOWS_FILE_URI_DRIVE_PATTERN.test(decoded) ? decoded.slice(1) : decoded;
    return isStrictAbsoluteSystemPath(normalized) ? normalized : null;
}

/**
 * Validates and normalizes an incoming `local_path` link target (absolute POSIX, Windows drive,
 * `~` home shorthand, or `file:///` URI), stripping trailing non-root separators and failing closed
 * on traversal, UNC/network hosts, ADS, lone surrogates, or control/`BiDi` characters.
 * @param {unknown} rawTarget Raw link target string from `.nom` document or host event.
 * @returns {string | null}
 */
export function normalizeLocalPathLinkTarget(rawTarget) {
    if (typeof rawTarget !== "string") {
        return null;
    }
    const trimmed = rawTarget.trim();
    if (
        trimmed.length === 0 ||
        exceedsUtf8ByteLimit(trimmed, MAX_SYSTEM_PATH_BYTES) ||
        hasUnpairedSurrogate(trimmed) ||
        hasForbiddenControlOrBidi(trimmed)
    ) {
        return null;
    }
    if (trimmed.toLowerCase().startsWith(FILE_URI_SCHEME_PREFIX)) {
        const decoded = normalizeFileUriToLocalPath(trimmed);
        if (decoded === null) {
            return null;
        }
        const cleaned = stripTrailingSystemSeparators(decoded);
        return isStrictAbsoluteSystemPath(cleaned) ? cleaned : null;
    }
    if (isTildeShorthand(trimmed)) {
        if (trimmed.length > 1) {
            const tail = trimmed.slice(2);
            if (
                tail.startsWith("/") ||
                tail.startsWith("\\") ||
                WINDOWS_DRIVE_COLON_PATTERN.test(tail)
            ) {
                return null;
            }
        }
        if (!isSafeSystemPath(trimmed)) {
            return null;
        }
        const cleanedTilde = trimmed.replace(TRAILING_SEPARATORS_PATTERN, "");
        return cleanedTilde.length > 0 ? cleanedTilde : "~";
    }
    if (!isStrictAbsoluteSystemPath(trimmed)) {
        return null;
    }
    const cleaned = stripTrailingSystemSeparators(trimmed);
    return isStrictAbsoluteSystemPath(cleaned) ? cleaned : null;
}

/**
 * Strips C0/DEL/C1 control and Unicode BiDi override code units from untrusted text,
 * preserving UTF-16 surrogate pairs and stopping early once `maxLength` safe code units are collected.
 * @param {unknown} text Raw text.
 * @param {number} [maxLength] Optional upper bound on retained UTF-16 code units.
 * @returns {string}
 */
export function stripControlCharacters(text, maxLength = Infinity) {
    const limit = typeof maxLength === "number" && !Number.isNaN(maxLength) ? maxLength : Infinity;
    if (typeof text !== "string" || text.length === 0 || limit <= 0) {
        return "";
    }
    let result = "";
    for (let index = 0; index < text.length && result.length < limit; index += 1) {
        const code = text.charCodeAt(index);
        if (isForbiddenControlOrBidiCode(code)) {
            continue;
        }
        if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
            const nextCode = text.charCodeAt(index + 1);
            if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
                if (result.length + 2 > limit) {
                    break;
                }
                result += text[index] + text[index + 1];
                index += 1;
                continue;
            }
        }
        result += text[index];
    }
    return result;
}

/**
 * Strips trailing separators from a desktop path while preserving `/` and `X:\`/`X:/` roots.
 * @param {string} rawPath Candidate desktop path.
 * @returns {string}
 */
export function stripTrailingSystemSeparators(rawPath) {
    if (rawPath.length === 0) {
        return "";
    }
    if (POSIX_ROOT_ONLY_PATTERN.test(rawPath)) {
        return "/";
    }
    return WINDOWS_DRIVE_ROOT_TRAILING_PATTERN.test(rawPath)
        ? rawPath.slice(0, 3)
        : rawPath.replace(TRAILING_SEPARATORS_PATTERN, "");
}

/**
 * Checks whether all vault-relative path segments satisfy byte bounds, containment,
 * reserved-device, and internal-dir rules.
 * @param {Array<string>} segments Split path segments.
 * @returns {boolean}
 */
function areVaultSegmentsSafe(segments) {
    if (segments.length === 0 || segments.length > MAX_PATH_SEGMENTS) {
        return false;
    }
    for (const segment of segments) {
        if (
            segment.length === 0 ||
            exceedsUtf8ByteLimit(segment, MAX_SEGMENT_BYTES) ||
            segment.endsWith(".") ||
            TRAILING_WHITESPACE_PATTERN.test(segment) ||
            isInvalidSystemSegment(segment) ||
            isWindowsReservedDeviceName(segment)
        ) {
            return false;
        }
        if (segment.trim().replace(TRAILING_DOTS_AND_SPACES_PATTERN, "").toLowerCase() === INTERNAL_METADATA_DIR) {
            return false;
        }
    }
    return true;
}

/**
 * Counts Unicode scalar values in `text`, returning `-1` if any unpaired UTF-16 surrogate appears.
 * @param {string} text Candidate string.
 * @returns {number}
 */
function countUnicodeScalars(text) {
    let scalarCount = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0xd800 || code > 0xdfff) {
            scalarCount += 1;
            continue;
        }
        const nextCode = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
        if (code > 0xdbff || nextCode < 0xdc00 || nextCode > 0xdfff) {
            return -1;
        }
        index += 1;
        scalarCount += 1;
    }
    return scalarCount;
}

/**
 * Converts an ASCII hex digit byte to its numeric nibble (`0..15`), or `-1` when invalid.
 * @param {number} byteValue ASCII byte value.
 * @returns {number}
 */
function decodeHexNibble(byteValue) {
    if (byteValue >= 0x30 && byteValue <= 0x39) {
        return byteValue - 0x30;
    }
    if (byteValue >= 0x61 && byteValue <= 0x66) {
        return byteValue - 0x61 + 10;
    }
    if (byteValue >= 0x41 && byteValue <= 0x46) {
        return byteValue - 0x41 + 10;
    }
    return -1;
}

/**
 * Strictly percent-decodes a URI path component into UTF-8, rejecting malformed `%XX` escapes,
 * NUL bytes (`0x00`), and invalid UTF-8 byte sequences.
 * @param {string} raw Encoded path string.
 * @returns {string | null}
 */
function decodePercentUtf8Strict(raw) {
    const encoded = UTF8_ENCODER.encode(raw);
    const decodedBytes = new Uint8Array(encoded.length);
    let outIndex = 0;
    for (let index = 0; index < encoded.length; index += 1) {
        const current = encoded[index];
        if (current === 0) {
            return null;
        }
        if (current === 0x25) {
            if (index + 2 >= encoded.length) {
                return null;
            }
            const high = decodeHexNibble(encoded[index + 1]);
            const low = decodeHexNibble(encoded[index + 2]);
            if (high < 0 || low < 0) {
                return null;
            }
            const byteValue = (high << 4) | low;
            if (byteValue === 0) {
                return null;
            }
            decodedBytes[outIndex] = byteValue;
            outIndex += 1;
            index += 2;
        } else {
            decodedBytes[outIndex] = current;
            outIndex += 1;
        }
    }
    try {
        return UTF8_DECODER_FATAL.decode(decodedBytes.subarray(0, outIndex));
    } catch {
        return null;
    }
}

/**
 * Returns true when any code unit in `text` is a forbidden control or BiDi override scalar.
 * @param {string} text Candidate string.
 * @returns {boolean}
 */
function hasForbiddenControlOrBidi(text) {
    for (let index = 0; index < text.length; index += 1) {
        if (isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
            return true;
        }
    }
    return false;
}

/**
 * Returns true when `text` contains any lone UTF-16 high or low surrogate code unit.
 * @param {string} text Candidate string.
 * @returns {boolean}
 */
function hasUnpairedSurrogate(text) {
    return countUnicodeScalars(text) < 0;
}

/**
 * Checks whether a vault-relative path contains disallowed characters or percent-encoded slashes.
 * @param {string} candidate Candidate path.
 * @returns {boolean}
 */
function hasUnsafeVaultPathCharacters(candidate) {
    const lowered = candidate.toLowerCase();
    return (
        lowered.includes("%2f") ||
        lowered.includes("%5c") ||
        candidate.includes("\\") ||
        candidate.includes(":") ||
        hasForbiddenControlOrBidi(candidate)
    );
}

/**
 * Returns true when `code` is C0/DEL/C1 control or Unicode BiDi override/isolate.
 * @param {number} code UTF-16 code unit.
 * @returns {boolean}
 */
function isForbiddenControlOrBidiCode(code) {
    return (
        code <= 0x1f ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x061c ||
        code === 0x200e ||
        code === 0x200f ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
    );
}

/**
 * Returns true when a system path segment resolves to empty, `.`, or `..` after trimming spaces and trailing dots.
 * @param {string} segment Individual system path segment.
 * @returns {boolean}
 */
function isInvalidSystemSegment(segment) {
    const stripped = segment.trim().replace(TRAILING_DOTS_AND_SPACES_PATTERN, "");
    return stripped.length === 0 || stripped === "." || stripped === "..";
}

/**
 * Returns true when `segment` matches a Windows reserved DOS device name (bare or before its first `.`).
 * @param {string} segment Candidate path segment.
 * @returns {boolean}
 */
function isWindowsReservedDeviceName(segment) {
    const firstDot = segment.indexOf(".");
    const base = (firstDot >= 0 ? segment.slice(0, firstDot) : segment).trim();
    return WINDOWS_RESERVED_DEVICE_PATTERN.test(base);
}
