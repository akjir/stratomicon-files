// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { isSafeSingleSegment } from "../ui/domain/file_browser_path_security.js";
import {
    ARCHIVE_FORMAT_OPTIONS,
    buildDefaultArchiveName,
    DEFAULT_ARCHIVE_FORMAT,
    ensureArchiveExtension,
    inferArchiveFormatFromName,
    isSupportedArchiveFormat,
    normalizeArchiveFormat,
    promptCompressArchive,
    replaceArchiveExtension,
    selectArchiveNameStem,
    validateCompressCandidate,
} from "../ui/views/file_browser_compress_dialog.js";
import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

const { createOverlayService } = STRATOMICON_UI.overlays;

function makeEntry(name, overrides = {}) {
    return {
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension: "",
        isDir: false,
        isExecutable: false,
        isHidden: name.startsWith("."),
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: "",
        modifiedAtMs: null,
        name,
        originalPath: null,
        path: `/home/stefan/${name}`,
        permissionsText: null,
        sizeBytes: 32,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}

test("archive format helpers normalize, infer, replace, append, and bound UTF-8 filenames safely", () => {
    assert.equal(DEFAULT_ARCHIVE_FORMAT, "zip");
    assert.deepEqual(
        ARCHIVE_FORMAT_OPTIONS.map((item) => ({ extension: item.extension, format: item.format, label: item.label })),
        [
            { extension: ".zip", format: "zip", label: "ZIP (.zip)" },
            { extension: ".tar.gz", format: "tar.gz", label: "TAR.GZ (.tar.gz)" },
        ]
    );

    assert.equal(isSupportedArchiveFormat("zip"), true);
    assert.equal(isSupportedArchiveFormat("tar.gz"), true);
    assert.equal(isSupportedArchiveFormat("tgz"), false);
    assert.equal(isSupportedArchiveFormat("rar"), false);

    assert.equal(normalizeArchiveFormat("ZIP"), "zip");
    assert.equal(normalizeArchiveFormat("tar.gz"), "tar.gz");
    assert.equal(normalizeArchiveFormat("TGZ"), "tar.gz");
    assert.equal(normalizeArchiveFormat("unknown"), "zip");
    assert.equal(normalizeArchiveFormat("", "tar.gz"), "tar.gz");

    assert.equal(inferArchiveFormatFromName("release.zip"), "zip");
    assert.equal(inferArchiveFormatFromName("release.ZIP"), "zip");
    assert.equal(inferArchiveFormatFromName("release.tar.gz"), "tar.gz");
    assert.equal(inferArchiveFormatFromName("release.TAR.GZ"), "tar.gz");
    assert.equal(inferArchiveFormatFromName("release.tgz"), "tar.gz");
    assert.equal(inferArchiveFormatFromName("İstanbul.tar.gz"), "tar.gz");
    assert.equal(inferArchiveFormatFromName("release"), null);
    assert.equal(inferArchiveFormatFromName(".zip"), null);
    assert.equal(inferArchiveFormatFromName(".tar.gz"), null);
    assert.equal(inferArchiveFormatFromName(".tgz"), null);

    assert.equal(replaceArchiveExtension("notes.txt.zip", "tar.gz"), "notes.txt.tar.gz");
    assert.equal(replaceArchiveExtension("notes.txt.tar.gz", "zip"), "notes.txt.zip");
    assert.equal(replaceArchiveExtension("notes.tgz", "zip"), "notes.zip");
    assert.equal(replaceArchiveExtension("İstanbul.ZIP", "tar.gz"), "İstanbul.tar.gz");
    assert.equal(replaceArchiveExtension("İstanbul.TAR.GZ", "zip"), "İstanbul.zip");
    assert.equal(replaceArchiveExtension("release", "tar.gz"), "release.tar.gz");
    assert.equal(replaceArchiveExtension("  release.zip  ", "tar.gz"), "release.tar.gz");
    assert.equal(replaceArchiveExtension("", "tar.gz"), "");
    assert.equal(replaceArchiveExtension(".zip", "tar.gz"), ".zip");
    assert.equal(replaceArchiveExtension(".tar.gz", "zip"), ".tar.gz");
    assert.equal(replaceArchiveExtension(".tgz", "zip"), ".tgz");

    assert.equal(ensureArchiveExtension("release", "zip"), "release.zip");
    assert.equal(ensureArchiveExtension("release.zip", "zip"), "release.zip");
    assert.equal(ensureArchiveExtension("release.ZIP", "zip"), "release.ZIP");
    assert.equal(ensureArchiveExtension("release", "tar.gz"), "release.tar.gz");
    assert.equal(ensureArchiveExtension("release.tar.gz", "tar.gz"), "release.tar.gz");
    assert.equal(ensureArchiveExtension("release.tgz", "tar.gz"), "release.tgz");
    assert.equal(ensureArchiveExtension("release.v1", "tar.gz"), "release.v1.tar.gz");

    assert.equal(buildDefaultArchiveName([makeEntry("report.pdf")], "zip"), "report.pdf.zip");
    assert.equal(buildDefaultArchiveName([makeEntry("project", { isDir: true })], "tar.gz"), "project.tar.gz");
    assert.equal(buildDefaultArchiveName([], "zip"), "archive.zip");
    assert.equal(buildDefaultArchiveName([makeEntry(".env")], "zip"), ".env.zip");

    // 253-byte ASCII name + ".tar.gz" (7 bytes) must clamp to <= 255 UTF-8 bytes safely.
    const longAscii = "a".repeat(253);
    const boundedAscii = buildDefaultArchiveName([makeEntry(longAscii)], "tar.gz");
    assert.equal(boundedAscii.endsWith(".tar.gz"), true);
    assert.equal(isSafeSingleSegment(boundedAscii), true, "clamped ASCII default name must be a safe segment");

    // Multi-byte emoji stem (4 UTF-8 bytes / 2 UTF-16 code units each) must never split surrogate pairs.
    const longEmoji = "\u{1F4C1}".repeat(70);
    const boundedEmoji = buildDefaultArchiveName([makeEntry(longEmoji)], "tar.gz");
    assert.equal(boundedEmoji.endsWith(".tar.gz"), true);
    assert.equal(isSafeSingleSegment(boundedEmoji), true, "clamped emoji default name must not split surrogates");
});

test("validateCompressCandidate rejects traversal, bare extensions, UTF-8 overflow, reserved names, and collisions", () => {
    const existing = new Set(["taken.tar.gz", "existing.zip"]);

    const okZip = validateCompressCandidate("bundle", "zip", existing, true);
    assert.deepEqual(okZip, { archiveName: "bundle.zip", error: null, format: "zip" });

    const okTgz = validateCompressCandidate("bundle.tgz", "tar.gz", existing, true);
    assert.deepEqual(okTgz, { archiveName: "bundle.tgz", error: null, format: "tar.gz" });

    assert.equal(validateCompressCandidate("", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate("   ", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate(".zip", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate(".tar.gz", "tar.gz").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate(".tgz", "tar.gz").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate("../evil.zip", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate("sub/out.zip", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate("CON", "zip").error, "Enter a valid archive filename.");
    assert.equal(validateCompressCandidate("a\u202Eb.zip", "zip").error, "Enter a valid archive filename.");

    // 252-byte name is valid alone, but appending ".tar.gz" exceeds 255 bytes and must fail validation.
    const overflowResult = validateCompressCandidate("x".repeat(252), "tar.gz");
    assert.equal(overflowResult.archiveName, null);
    assert.equal(overflowResult.error, "Enter a valid archive filename.");

    // Sibling collision check (case-insensitive vs case-sensitive).
    const collision = validateCompressCandidate("TAKEN", "tar.gz", existing, true);
    assert.equal(collision.archiveName, null);
    assert.equal(collision.error, '"TAKEN.tar.gz" already exists in this folder.');

    const caseSensitiveOk = validateCompressCandidate("TAKEN", "tar.gz", existing, false);
    assert.deepEqual(caseSensitiveOk, { archiveName: "TAKEN.tar.gz", error: null, format: "tar.gz" });
});

test("selectArchiveNameStem highlights the stem before .zip, .tar.gz, and .tgz extensions", () => {
    const documentObject = new MockDocument();
    const input = documentObject.createElement("input");

    input.value = "notes.txt.zip";
    selectArchiveNameStem(input);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "notes.txt".length);

    input.value = "project.tar.gz";
    selectArchiveNameStem(input);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "project".length);

    input.value = "İstanbul.TAR.GZ";
    selectArchiveNameStem(input);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "İstanbul".length);

    input.value = "backup.tgz";
    selectArchiveNameStem(input);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "backup".length);

    input.value = "plain";
    selectArchiveNameStem(input);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "plain".length);
});

test("promptCompressArchive syncs filename and format selector, validates inline, and submits chosen format", async () => {
    const documentObject = new MockDocument();
    const overlays = createOverlayService({ documentObject, shell: {} });
    const lifecycleController = new AbortController();

    const resultPromise = promptCompressArchive({
        caseInsensitive: true,
        documentObject,
        entries: [makeEntry("report.pdf")],
        existingNames: new Set(["taken.tar.gz"]),
        lifecycleSignal: lifecycleController.signal,
        overlays,
        ui: STRATOMICON_UI,
    });

    const input = documentObject.body.querySelector('[data-sf-compress-name="true"]');
    const formatSelect = documentObject.body.querySelector('[data-sf-compress-format="true"]');
    const confirmButton = documentObject.body.querySelector('[data-sf-compress-confirm="true"]');
    const errorNode = documentObject.body.querySelector(".skit-field-error");

    assert.equal(Boolean(input), true, "compress name input must mount");
    assert.equal(Boolean(formatSelect), true, "compress format selector must mount");
    assert.equal(Boolean(confirmButton), true, "compress confirm button must mount");
    assert.equal(input.value, "report.pdf.zip");
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, "report.pdf".length);
    assert.equal(formatSelect.value, "zip");
    assert.equal(input.getAttribute("id"), null, "must not attach custom global DOM IDs");
    assert.equal(formatSelect.getAttribute("id"), null, "must not attach custom global DOM IDs");

    // Switching format updates extension from .zip to .tar.gz.
    formatSelect.value = "tar.gz";
    formatSelect.dispatchEvent({ type: "change" });
    assert.equal(input.value, "report.pdf.tar.gz");

    // Submitting a colliding name shows inline error without closing the modal.
    input.value = "taken";
    input.dispatchEvent({ type: "input" });
    confirmButton.click();
    assert.equal(overlays.isModalOpen(), true, "invalid submission must keep modal open");
    assert.equal(errorNode.hidden, false);
    assert.equal(errorNode.textContent, '"taken.tar.gz" already exists in this folder.');

    // Typing a .zip extension clears the inline error and syncs the format selector back to zip.
    input.value = "release.zip";
    input.dispatchEvent({ type: "input" });
    assert.equal(errorNode.hidden, true);
    assert.equal(formatSelect.value, "zip");

    // Switching format to tar.gz and pressing Enter while IME composing must not submit prematurely.
    formatSelect.value = "tar.gz";
    formatSelect.dispatchEvent({ type: "change" });
    assert.equal(input.value, "release.tar.gz");
    input.dispatchEvent({ isComposing: true, key: "Enter", type: "keydown" });
    assert.equal(overlays.isModalOpen(), true, "IME composing Enter must not submit dialog");
    input.dispatchEvent({ key: "Enter", type: "keydown" });

    const outcome = await resultPromise;
    assert.deepEqual(outcome, { archiveName: "release.tar.gz", format: "tar.gz" });
    assert.equal(overlays.isModalOpen(), false);
    overlays.dispose();
});

test("promptCompressArchive settles cleanly with null on Cancel, Escape, lifecycle abort, and disposed overlays", async () => {
    const documentObject = new MockDocument();
    const overlays = createOverlayService({ documentObject, shell: {} });

    // 1. Cancel button.
    const cancelPromise = promptCompressArchive({
        documentObject,
        entries: [makeEntry("a.txt")],
        overlays,
        ui: STRATOMICON_UI,
    });
    const cancelButton = documentObject.body.querySelector('[data-sf-compress-cancel="true"]');
    assert.equal(Boolean(cancelButton), true);
    cancelButton.click();
    assert.equal(await cancelPromise, null);
    assert.equal(overlays.isModalOpen(), false);

    // 2. Escape dismissal.
    const escapePromise = promptCompressArchive({
        documentObject,
        entries: [makeEntry("a.txt")],
        overlays,
        ui: STRATOMICON_UI,
    });
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(await escapePromise, null);
    assert.equal(overlays.isModalOpen(), false);

    // 3. Lifecycle abort while dialog is open closes modal and resolves null.
    const lifecycleAbort = new AbortController();
    const abortPromise = promptCompressArchive({
        documentObject,
        entries: [makeEntry("a.txt")],
        lifecycleSignal: lifecycleAbort.signal,
        overlays,
        ui: STRATOMICON_UI,
    });
    assert.equal(overlays.isModalOpen(), true);
    lifecycleAbort.abort();
    assert.equal(await abortPromise, null);
    assert.equal(overlays.isModalOpen(), false);

    // 4. Pre-aborted lifecycleSignal resolves null immediately without opening modal.
    const preAborted = await promptCompressArchive({
        documentObject,
        entries: [makeEntry("a.txt")],
        lifecycleSignal: lifecycleAbort.signal,
        overlays,
        ui: STRATOMICON_UI,
    });
    assert.equal(preAborted, null);
    assert.equal(overlays.isModalOpen(), false);

    // 5. Disposed overlay resolves null immediately instead of hanging.
    overlays.dispose();
    const afterDispose = await promptCompressArchive({
        documentObject,
        entries: [makeEntry("a.txt")],
        overlays,
        ui: STRATOMICON_UI,
    });
    assert.equal(afterDispose, null);
});
