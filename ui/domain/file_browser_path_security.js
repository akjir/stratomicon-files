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
const WINDOWS_DRIVE_COLON_PATTERN = /^[A-Za-z]:/;
const WINDOWS_DRIVE_ROOT_TRAILING_PATTERN = /^[A-Za-z]:[\\/]+$/;
const WINDOWS_FILE_URI_BARE_DRIVE_PATTERN = /^\/[A-Za-z]:$/;
const WINDOWS_FILE_URI_DRIVE_PATTERN = /^\/[A-Za-z]:[\\/]/;

export const LEADING_DOUBLE_SEPARATOR_PATTERN = /^[\\/]{2}/;
export const MAX_SEGMENT_BYTES = 255;
export const POSIX_ROOT_ONLY_PATTERN = /^\/+$/;
export const TRAILING_DOTS_AND_SPACES_PATTERN = /[\s.]+$/;
export const TRAILING_SEPARATORS_PATTERN = /[\\/]+$/;
export const UTF8_DECODER_FATAL = new TextDecoder("utf-8", { fatal: true });
export const UTF8_ENCODER = new TextEncoder();
export const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;

/**
 * Checks whether `text` exceeds `maxBytes` when UTF-8 encoded without allocating.
 * @param {string} text Candidate string.
 * @param {number} maxBytes Maximum inclusive UTF-8 byte count.
 * @returns {boolean}
 */
export function exceedsUtf8ByteLimit(text, maxBytes) {
    return exceedsUtf8ByteLimitRange(text, 0, text.length, maxBytes);
}

/**
 * Returns true when `candidate` is a valid cross-platform single filename or folder name segment (`<= 255` UTF-8 bytes).
 * @param {unknown} candidate Raw segment text.
 * @returns {boolean}
 */
export function isSafeSingleSegment(candidate) {
    if (typeof candidate !== "string") {
        return false;
    }
    const length = candidate.length;
    if (length === 0 || length > MAX_SEGMENT_BYTES) {
        return false;
    }
    if (isWhitespaceCode(candidate.charCodeAt(0)) || isWhitespaceCode(candidate.charCodeAt(length - 1))) {
        return false;
    }
    return isSafeVaultSegmentRange(candidate, 0, length, true) > 0;
}

/**
 * Validates a desktop Windows or Linux absolute path (or `~` home shorthand) free of traversal,
 * UNC, ADS, NUL, lone surrogates, and BiDi/control chars.
 * @param {unknown} candidate Candidate desktop path.
 * @returns {boolean}
 */
export function isSafeSystemPath(candidate) {
    if (typeof candidate !== "string") {
        return false;
    }
    const length = candidate.length;
    if (length === 0 || length > MAX_SYSTEM_PATH_BYTES) {
        return false;
    }
    const firstCode = candidate.charCodeAt(0);
    if (isWhitespaceCode(firstCode) || isWhitespaceCode(candidate.charCodeAt(length - 1))) {
        return false;
    }
    if (length >= 2 && isPathSeparatorCode(firstCode) && isPathSeparatorCode(candidate.charCodeAt(1))) {
        return false;
    }
    const isPosix = firstCode === 0x2f || isTildeShorthand(candidate);
    const isWindows = !isPosix && isWindowsDrivePrefix(candidate);
    if (!isPosix && !isWindows) {
        return false;
    }
    let totalBytes = isWindows ? 2 : 0;
    let segmentStart = -1;
    for (let index = isWindows ? 2 : 0; index < length; index += 1) {
        const code = candidate.charCodeAt(index);
        if (isForbiddenControlOrBidiCode(code) || (isWindows && code === 0x3a)) {
            return false;
        }
        if (isPathSeparatorCode(code)) {
            totalBytes += 1;
            if (totalBytes > MAX_SYSTEM_PATH_BYTES) {
                return false;
            }
            if (segmentStart >= 0) {
                if (isInvalidSystemSegmentRange(candidate, segmentStart, index)) {
                    return false;
                }
                segmentStart = -1;
            }
            continue;
        }
        if (segmentStart < 0) {
            segmentStart = index;
        }
        if (code < 0x80) {
            totalBytes += 1;
        } else if (code < 0x800) {
            totalBytes += 2;
        } else if (code >= 0xd800 && code <= 0xdfff) {
            if (code > 0xdbff || index + 1 >= length) {
                return false;
            }
            const nextCode = candidate.charCodeAt(index + 1);
            if (nextCode < 0xdc00 || nextCode > 0xdfff) {
                return false;
            }
            totalBytes += 4;
            index += 1;
        } else {
            totalBytes += 3;
        }
        if (totalBytes > MAX_SYSTEM_PATH_BYTES) {
            return false;
        }
    }
    return segmentStart < 0 || !isInvalidSystemSegmentRange(candidate, segmentStart, length);
}

/**
 * Validates a clean vault-relative path free of traversal, controls, lone surrogates,
 * encoded slashes, reserved devices, oversized segments, and `.stratomicon`.
 * @param {unknown} candidate Candidate relative path.
 * @returns {boolean}
 */
export function isSafeVaultRelativePath(candidate) {
    if (typeof candidate !== "string") {
        return false;
    }
    const length = candidate.length;
    if (length === 0 || length > MAX_PATH_BYTES) {
        return false;
    }
    const firstCode = candidate.charCodeAt(0);
    const lastCode = candidate.charCodeAt(length - 1);
    if (
        firstCode === 0x2f ||
        lastCode === 0x2f ||
        isWhitespaceCode(firstCode) ||
        isWhitespaceCode(lastCode)
    ) {
        return false;
    }
    let totalBytes = 0;
    let segmentCount = 0;
    let segmentStart = 0;
    for (let index = 0; index <= length; index += 1) {
        if (index < length && candidate.charCodeAt(index) !== 0x2f) {
            continue;
        }
        segmentCount += 1;
        if (segmentCount > MAX_PATH_SEGMENTS) {
            return false;
        }
        const segmentBytes = isSafeVaultSegmentRange(candidate, segmentStart, index, false);
        if (segmentBytes <= 0) {
            return false;
        }
        totalBytes += segmentBytes + (index < length ? 1 : 0);
        if (totalBytes > MAX_PATH_BYTES) {
            return false;
        }
        segmentStart = index + 1;
    }
    return segmentCount > 0;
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
 * Decodes a `file:///...` URI (case-insensitive scheme per RFC 3986) into a validated local OS path
 * string, rejecting non-empty hosts, UNC or mixed-separator prefixes, bare Windows drives, raw spaces,
 * unencoded `?`/`#` (RFC 8089), malformed `%XX` escapes, NUL bytes, invalid UTF-8, traversal (`..` / `.`),
 * ADS `:`, and control/`BiDi` scalars.
 * @param {unknown} rawUri Candidate `file:///` URI string.
 * @returns {string | null}
 */
export function normalizeFileUriToLocalPath(rawUri) {
    if (
        typeof rawUri !== "string" ||
        rawUri.length < FILE_URI_LOCAL_PREFIX.length ||
        rawUri.trim() !== rawUri ||
        exceedsUtf8ByteLimit(rawUri, MAX_SYSTEM_PATH_BYTES) ||
        hasUnpairedSurrogate(rawUri) ||
        rawUri.slice(0, FILE_URI_LOCAL_PREFIX.length).toLowerCase() !== FILE_URI_LOCAL_PREFIX
    ) {
        return null;
    }
    const encodedPath = rawUri.slice("file://".length);
    if (
        encodedPath.length === 0 ||
        encodedPath.includes(" ") ||
        encodedPath.includes("?") ||
        encodedPath.includes("#") ||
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
 * preserving UTF-16 surrogate pairs and returning clean inputs without allocating.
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
    let startIndex = 0;
    if (limit === Infinity || Number.isInteger(limit)) {
        const scanLimit = Math.min(text.length, limit);
        let firstDirtyIndex = -1;
        for (let index = 0; index < scanLimit; index += 1) {
            if (isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
                firstDirtyIndex = index;
                break;
            }
        }
        if (firstDirtyIndex < 0) {
            if (text.length <= limit) {
                return text;
            }
            const lastCode = text.charCodeAt(scanLimit - 1);
            if (lastCode >= 0xd800 && lastCode <= 0xdbff && scanLimit < text.length) {
                const nextCode = text.charCodeAt(scanLimit);
                if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
                    return text.slice(0, scanLimit - 1);
                }
            }
            return text.slice(0, scanLimit);
        }
        result = text.slice(0, firstDirtyIndex);
        startIndex = firstDirtyIndex + 1;
    }
    for (let index = startIndex; index < text.length && result.length < limit; index += 1) {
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

function equalsAsciiCaseInsensitiveRange(text, start, end, lowercaseTarget) {
    if (end - start !== lowercaseTarget.length) {
        return false;
    }
    for (let offset = 0; offset < lowercaseTarget.length; offset += 1) {
        let code = text.charCodeAt(start + offset);
        if (code >= 0x41 && code <= 0x5a) {
            code += 32;
        }
        if (code !== lowercaseTarget.charCodeAt(offset)) {
            return false;
        }
    }
    return true;
}

function exceedsUtf8ByteLimitRange(text, start, end, maxBytes) {
    const length = end - start;
    if (length > maxBytes) {
        return true;
    }
    if (length * 3 <= maxBytes) {
        return false;
    }
    let bytes = 0;
    for (let index = start; index < end; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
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
        if (bytes > maxBytes) {
            return true;
        }
    }
    return false;
}

function hasForbiddenControlOrBidi(text) {
    for (let index = 0; index < text.length; index += 1) {
        if (isForbiddenControlOrBidiCode(text.charCodeAt(index))) {
            return true;
        }
    }
    return false;
}

function hasUnpairedSurrogate(text) {
    return countUnicodeScalars(text) < 0;
}

function isEncodedSlashAt(text, index, end) {
    if (index + 2 >= end) {
        return false;
    }
    const first = text.charCodeAt(index + 1);
    const second = text.charCodeAt(index + 2);
    return (
        (first === 0x32 && (second === 0x66 || second === 0x46)) ||
        (first === 0x35 && (second === 0x63 || second === 0x43))
    );
}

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

function isInvalidSystemSegmentRange(text, start, end) {
    let trimStart = start;
    while (trimStart < end && isWhitespaceCode(text.charCodeAt(trimStart))) {
        trimStart += 1;
    }
    let trimEnd = end;
    while (trimEnd > trimStart) {
        const code = text.charCodeAt(trimEnd - 1);
        if (code === 0x2e || isWhitespaceCode(code)) {
            trimEnd -= 1;
        } else {
            break;
        }
    }
    const strippedLength = trimEnd - trimStart;
    if (strippedLength === 0) {
        return true;
    }
    if (strippedLength === 1) {
        return text.charCodeAt(trimStart) === 0x2e;
    }
    return (
        strippedLength === 2 &&
        text.charCodeAt(trimStart) === 0x2e &&
        text.charCodeAt(trimStart + 1) === 0x2e
    );
}

function isPathSeparatorCode(code) {
    return code === 0x2f || code === 0x5c;
}

/**
 * Validates one vault or single-filename segment range `[start, end)` in a single zero-allocation pass,
 * returning its UTF-8 byte length (`1..MAX_SEGMENT_BYTES`) when safe or `-1` when rejected.
 * @param {string} text Source string.
 * @param {number} start Inclusive segment start index.
 * @param {number} end Exclusive segment end index.
 * @param {boolean} rejectWindowsIllegal Whether to reject Windows filename illegal characters (`< > " | ? *` and `/`).
 * @returns {number}
 */
function isSafeVaultSegmentRange(text, start, end, rejectWindowsIllegal) {
    const segmentLength = end - start;
    if (segmentLength <= 0 || segmentLength > MAX_SEGMENT_BYTES) {
        return -1;
    }
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode === 0x2e || isWhitespaceCode(lastCode)) {
        return -1;
    }
    let bytes = 0;
    let firstDotIndex = -1;
    for (let index = start; index < end; index += 1) {
        const code = text.charCodeAt(index);
        if (
            isForbiddenControlOrBidiCode(code) ||
            code === 0x5c ||
            code === 0x3a ||
            (code === 0x25 && isEncodedSlashAt(text, index, end)) ||
            (rejectWindowsIllegal && isWindowsIllegalFilenameCode(code))
        ) {
            return -1;
        }
        if (code === 0x2e && firstDotIndex < 0) {
            firstDotIndex = index;
        }
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdfff) {
            if (code > 0xdbff || index + 1 >= end) {
                return -1;
            }
            const nextCode = text.charCodeAt(index + 1);
            if (nextCode < 0xdc00 || nextCode > 0xdfff) {
                return -1;
            }
            bytes += 4;
            index += 1;
        } else {
            bytes += 3;
        }
        if (bytes > MAX_SEGMENT_BYTES) {
            return -1;
        }
    }
    let trimStart = start;
    while (trimStart < end && isWhitespaceCode(text.charCodeAt(trimStart))) {
        trimStart += 1;
    }
    const strippedLength = end - trimStart;
    if (
        strippedLength === 0 ||
        (strippedLength === 1 && text.charCodeAt(trimStart) === 0x2e) ||
        (strippedLength === 2 && text.charCodeAt(trimStart) === 0x2e && text.charCodeAt(trimStart + 1) === 0x2e) ||
        equalsAsciiCaseInsensitiveRange(text, trimStart, end, INTERNAL_METADATA_DIR) ||
        isWindowsReservedDeviceRange(text, start, firstDotIndex >= 0 ? firstDotIndex : end)
    ) {
        return -1;
    }
    return bytes;
}

function isWhitespaceCode(code) {
    if (code <= 0x20) {
        return code === 0x20 || (code >= 0x09 && code <= 0x0d);
    }
    if (code < 0x80) {
        return false;
    }
    return (
        code === 0xa0 ||
        code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x2028 ||
        code === 0x2029 ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x3000 ||
        code === 0xfeff
    );
}

function isWindowsDrivePrefix(text) {
    if (text.length < 3) {
        return false;
    }
    const driveCode = text.charCodeAt(0);
    const isAsciiLetter =
        (driveCode >= 0x41 && driveCode <= 0x5a) || (driveCode >= 0x61 && driveCode <= 0x7a);
    return isAsciiLetter && text.charCodeAt(1) === 0x3a && isPathSeparatorCode(text.charCodeAt(2));
}

function isWindowsIllegalFilenameCode(code) {
    return (
        code === 0x2f ||
        code === 0x3c ||
        code === 0x3e ||
        code === 0x22 ||
        code === 0x7c ||
        code === 0x3f ||
        code === 0x2a
    );
}

function isWindowsReservedDeviceRange(text, start, end) {
    let baseStart = start;
    while (baseStart < end && isWhitespaceCode(text.charCodeAt(baseStart))) {
        baseStart += 1;
    }
    let baseEnd = end;
    while (baseEnd > baseStart && isWhitespaceCode(text.charCodeAt(baseEnd - 1))) {
        baseEnd -= 1;
    }
    const baseLength = baseEnd - baseStart;
    if (baseLength === 3) {
        return (
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseEnd, "con") ||
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseEnd, "prn") ||
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseEnd, "aux") ||
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseEnd, "nul")
        );
    }
    if (baseLength === 4) {
        const lastDigit = text.charCodeAt(baseStart + 3);
        if (lastDigit < 0x31 || lastDigit > 0x39) {
            return false;
        }
        return (
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseStart + 3, "com") ||
            equalsAsciiCaseInsensitiveRange(text, baseStart, baseStart + 3, "lpt")
        );
    }
    return false;
}
