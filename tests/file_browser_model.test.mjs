// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    loadNormalizedConfigOptions,
    normalizeConfigOptions,
    normalizeViewMode,
    persistConfigOption,
    VALID_VIEW_MODES,
} from "../ui/domain/file_browser_config.js";
import {
    OPTION_RESTORE_SESSION,
    OPTION_SESSION_PATH,
    OPTION_SORT_DIRECTION,
} from "../ui/domain/file_browser_constants.js";
import {
    boundOpenSiblingPaths,
    buildOpenFileOptions,
    computeSelectionByteSummary,
    formatDetailedTimestamp,
    formatEntryTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
    formatPluginError,
} from "../ui/domain/file_browser_formatters.js";
import {
    cloneExplorerViewState,
    createExplorerLocation,
    createExplorerViewState,
    getExplorerViewState,
    resolveWindowShellHeaderMeta,
} from "../ui/domain/file_browser_model.js";
import {
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isStrictAbsoluteSystemPath,
    isTildeShorthand,
    isWithinScalarLimit,
    measureUtf8ByteLength,
    normalizeFileUriToLocalPath,
    normalizeLocalPathLinkTarget,
    stripControlCharacters,
} from "../ui/domain/file_browser_path_security.js";
import * as pathSecurityModule from "../ui/domain/file_browser_path_security.js";
import {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    expandHomeShorthand,
    extractBasename,
    extractLocationTitle,
    extractLowercaseExtension,
    getLocationPath,
    getParentPath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    NATURAL_NAME_COLLATOR,
    normalizePathCompareKey,
    normalizePathForCompare,
    resolveImmediateChildPath,
    resolvePathMode,
    resolveSystemPathFromVaultRelativePath,
    resolveVaultDirRelativePathFromSystemPath,
    resolveVaultRelativePathFromSystemPath,
} from "../ui/domain/file_browser_paths.js";
import * as pathsModule from "../ui/domain/file_browser_paths.js";
import {
    classifyExtensionCategory,
    classifyFileCategory,
    computeEntryDisplaySubpath,
    computeSearchRelativePath,
    defaultSortDirectionForField,
    matchesSearchFilter,
    normalizeSortDirection,
    normalizeSortField,
    parseSearchQuery,
    sortEntries,
    splitHighlightSegments,
    toggleSortDirection,
    VALID_SORT_DIRECTIONS,
    VALID_SORT_FIELDS,
} from "../ui/domain/file_browser_sort.js";
import * as sortModule from "../ui/domain/file_browser_sort.js";
import {
    createInitialExplorerState,
    findVisibleEntry,
    getSelectedEntries,
    getVisibleRowIds,
    indexVisibleRows,
    usesStratomiconFileHandling,
} from "../ui/domain/file_browser_state.js";
import {
    extractErrorCode as extractThumbnailPolicyErrorCode,
    extractThumbnailErrorCode,
    isSafeThumbnailUrl,
    resolveThumbnailTarget,
    resolveValidatedTargetFromRequest,
} from "../ui/domain/file_browser_thumbnail_policy.js";
import { hydrateTransferCandidates } from "../ui/domain/file_browser_transfer_codec.js";
import { EMPTY_STRING_SET } from "../ui/domain/file_browser_ui_helpers.js";
import { createWindowNavigation, getFocusPath, setFocusPath } from "../ui/domain/file_browser_workspace.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "../ui/views/file_icons.js";
import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

test("path validators block traversal, control/BiDi characters, encoded slashes, and .stratomicon", () => {
    assert.equal(isSafeVaultRelativePath("docs/specs/contract.md"), true);
    assert.equal(isSafeVaultRelativePath(".env"), true);
    assert.equal(isSafeVaultRelativePath("../escape.txt"), false);
    assert.equal(isSafeVaultRelativePath("docs/./readme.md"), false);
    assert.equal(isSafeVaultRelativePath("docs\\windows.txt"), false);
    assert.equal(isSafeVaultRelativePath("docs%2Fescape.txt"), false);
    assert.equal(isSafeVaultRelativePath(".stratomicon/config.nom"), false);
    assert.equal(isSafeVaultRelativePath(".STRATOMICON/plugins/x"), false);
    assert.equal(isSafeVaultRelativePath("bad\u202Ename.txt"), false);
    assert.equal(isSafeVaultRelativePath("bad\0name.txt"), false);
    assert.equal(isSafeVaultRelativePath("a".repeat(257)), false);

    assert.equal(isSafeSingleSegment("Projects"), true);
    assert.equal(isSafeSingleSegment("a/b"), false);
    assert.equal(isSafeSingleSegment(".."), false);
    assert.equal(isSafeSingleSegment(".stratomicon"), false);

    // Desktop Windows and Linux absolute system paths.
    assert.equal(isSafeSystemPath("/home/stefan/Development"), true);
    assert.equal(isSafeSystemPath("/"), true);
    assert.equal(isSafeSystemPath("C:\\Users\\Stefan\\Documents"), true);
    assert.equal(isSafeSystemPath("D:/Projects/stratomicon"), true);
    assert.equal(isSafeSystemPath("/home/stefan/../etc/passwd"), false);
    assert.equal(isSafeSystemPath("C:\\Users\\..\\Windows"), false);
    assert.equal(isSafeSystemPath("/home/stefan/\u202Eevil"), false);
    assert.equal(isSafeSystemPath("/home/stefan/\0null"), false);
});

test("breadcrumbs, parent resolution, and path joining work for vault, Linux, and Windows paths", () => {
    const linuxCrumbs = buildBreadcrumbSegments("/home/stefan/Development/stratomicon-files", {
        homePath: "/home/stefan",
        mode: "system",
    });
    assert.deepEqual(
        linuxCrumbs.map((segment) => segment.label),
        ["~", "Development", "stratomicon-files"]
    );
    assert.equal(linuxCrumbs[1].path, "/home/stefan/Development");

    const vaultCrumbs = buildBreadcrumbSegments("docs/specs", {
        homeLabel: "Vault",
        homePath: "",
        mode: "vault",
    });
    assert.deepEqual(
        vaultCrumbs.map((segment) => segment.label),
        ["Vault", "docs", "specs"]
    );
    assert.equal(vaultCrumbs[0].path, "");
    assert.equal(vaultCrumbs[2].path, "docs/specs");

    const winCrumbs = buildBreadcrumbSegments("C:\\Users\\Stefan\\Pictures", {
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        separator: "\\",
    });
    assert.deepEqual(
        winCrumbs.map((segment) => segment.label),
        ["~", "Pictures"]
    );

    assert.equal(getParentPath("docs/specs", "vault"), "docs");
    assert.equal(getParentPath("docs", "vault"), "");
    assert.equal(getParentPath("", "vault"), null);
    assert.equal(getParentPath("/home/stefan/Development", "system"), "/home/stefan");
    assert.equal(getParentPath("/", "system"), null);
    assert.equal(getParentPath("C:\\Users\\Stefan", "system"), "C:\\Users");
    assert.equal(getParentPath("C:\\", "system"), null);

    assert.equal(joinDirectoryPath("docs", "notes.nom", "vault"), "docs/notes.nom");
    assert.equal(joinDirectoryPath("", "notes.nom", "vault"), "notes.nom");
    assert.equal(joinDirectoryPath("/home/stefan", "Work", "system"), "/home/stefan/Work");
    assert.equal(joinDirectoryPath("C:\\Users", "Stefan", "system", "\\"), "C:\\Users\\Stefan");

    assert.equal(expandHomeShorthand("~", "/home/stefan", "/"), "/home/stefan");
    assert.equal(expandHomeShorthand("~/Documents/Specs", "/home/stefan", "/"), "/home/stefan/Documents/Specs");
    assert.equal(expandHomeShorthand("~\\Work", "C:\\Users\\Stefan", "\\"), "C:\\Users\\Stefan\\Work");
    assert.equal(expandHomeShorthand("/etc/hosts", "/home/stefan", "/"), "/etc/hosts");
    assert.equal(isSafeSystemPath("~\\Work"), true);

    // Immediate child resolution for return-navigation focus (vault, Linux, Windows).
    assert.equal(resolveImmediateChildPath("B", "", "vault"), "B");
    assert.equal(resolveImmediateChildPath("B/sub/leaf", "", "vault"), "B");
    assert.equal(resolveImmediateChildPath("work/B/sub", "work", "vault"), "work/B");
    assert.equal(resolveImmediateChildPath("work2/B", "work", "vault"), null);
    assert.equal(resolveImmediateChildPath("work", "work", "vault"), null);
    assert.equal(resolveImmediateChildPath("", "", "vault"), null);

    assert.equal(resolveImmediateChildPath("/home/stefan/B", "/home/stefan", "system", "/"), "/home/stefan/B");
    assert.equal(resolveImmediateChildPath("/home/stefan/B/sub/deep", "/home/stefan", "system", "/"), "/home/stefan/B");
    assert.equal(resolveImmediateChildPath("/home/stefan/B2", "/home/stefan/B", "system", "/"), null);
    assert.equal(resolveImmediateChildPath("/home/stefan", "/home/stefan", "system", "/"), null);
    assert.equal(resolveImmediateChildPath("/home", "/", "system", "/"), "/home");
    assert.equal(resolveImmediateChildPath("/home/stefan", "/", "system", "/"), "/home");
    assert.equal(resolveImmediateChildPath("/", "/", "system", "/"), null);

    assert.equal(
        resolveImmediateChildPath("C:\\Users\\Stefan\\B", "C:\\Users\\Stefan", "system", "\\"),
        "C:\\Users\\Stefan\\B"
    );
    assert.equal(
        resolveImmediateChildPath("C:\\Users\\Stefan\\B\\sub", "C:\\Users\\Stefan", "system", "\\"),
        "C:\\Users\\Stefan\\B"
    );
    assert.equal(resolveImmediateChildPath("C:\\Users\\Stefan", "C:\\", "system", "\\"), "C:\\Users");
    assert.equal(resolveImmediateChildPath("D:\\Users\\Stefan", "C:\\", "system", "\\"), null);
    assert.equal(resolveImmediateChildPath("C:\\Users2\\Stefan", "C:\\Users", "system", "\\"), null);
});

test("parseSearchQuery and matchesSearchFilter handle ext: filters alone and combined with names", () => {
    const extOnly = parseSearchQuery("ext:jpg,png");
    assert.equal(extOnly.nameQuery, "");
    assert.deepEqual(extOnly.extensions, ["jpg", "png"]);

    const combined = parseSearchQuery("folio ext:png,.svg");
    assert.equal(combined.nameQuery, "folio");
    assert.deepEqual(combined.extensions, ["png", "svg"]);

    const pngEntry = { extension: "png", isDir: false, name: "screenshot-folio.png", path: "images/screenshot-folio.png" };
    const txtEntry = { extension: "txt", isDir: false, name: "folio.txt", path: "folio.txt" };
    assert.equal(matchesSearchFilter(pngEntry, combined), true);
    assert.equal(matchesSearchFilter(txtEntry, combined), false);
    assert.equal(matchesSearchFilter(pngEntry, extOnly), true);
});

test("sortEntries supports Name, Kind, Newest, Oldest, Size, and Folders first toggle", () => {
    const sample = [
        { extension: "png", isDir: false, modifiedAtMs: 1000, name: "b.png", path: "b.png", sizeBytes: 500 },
        { extension: "", isDir: true, modifiedAtMs: 2000, name: "zeta", path: "zeta", sizeBytes: 0 },
        { extension: "js", isDir: false, modifiedAtMs: 3000, name: "a.js", path: "a.js", sizeBytes: 2000 },
    ];

    const byNameFoldersFirst = sortEntries(sample, { foldersFirst: true, sortBy: "name" });
    assert.deepEqual(byNameFoldersFirst.map((item) => item.name), ["zeta", "a.js", "b.png"]);

    const byNameMixed = sortEntries(sample, { foldersFirst: false, sortBy: "name" });
    assert.deepEqual(byNameMixed.map((item) => item.name), ["a.js", "b.png", "zeta"]);

    const bySize = sortEntries(sample, { foldersFirst: true, sortBy: "size" });
    assert.deepEqual(bySize.map((item) => item.name), ["zeta", "a.js", "b.png"]);

    const byNewest = sortEntries(sample, { foldersFirst: false, sortBy: "newest" });
    assert.deepEqual(byNewest.map((item) => item.name), ["a.js", "zeta", "b.png"]);

    const byOldest = sortEntries(sample, { foldersFirst: false, sortBy: "oldest" });
    assert.deepEqual(byOldest.map((item) => item.name), ["b.png", "zeta", "a.js"]);
});

test("normalizeConfigOptions resists prototype pollution and validates all schema fields", () => {
    const malicious = JSON.parse(
        '{"__proto__":{"polluted":true},"sort_by":"newest","folders_first":false,"view_mode":"grid","show_hidden":true,"session_path":"docs","pinned_paths":["docs","../bad"],"hidden_places":["Trash"]}'
    );
    const normalized = normalizeConfigOptions(malicious);
    assert.equal(normalized.sortBy, "newest");
    assert.equal(normalized.foldersFirst, false);
    assert.equal(normalized.viewMode, "grid");
    assert.equal(normalized.showHidden, true);
    assert.equal(normalized.sessionPath, "docs");
    assert.deepEqual(normalized.pinnedPaths, ["docs"]);
    assert.deepEqual(normalized.hiddenPlaces, ["Trash"]);
    assert.equal(({}).polluted, undefined);
});

test("formatters, unique copy naming, and safe SVG placeholder builders produce expected output", () => {
    assert.equal(formatFileSize(936), "936 B");
    assert.equal(formatFileSize(79770), "77.9 KB");
    assert.equal(formatFolderItemCount(0), "Empty");
    assert.equal(formatFolderItemCount(1), "1 item");
    assert.equal(formatFolderItemCount(15), "15 items");

    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const earlierToday = Date.UTC(2026, 11, 6, 10, 18, 0);
    assert.ok(formatEntryTimestamp(earlierToday, now).length > 0);
    assert.ok(formatDetailedTimestamp(earlierToday).length > 0);
    assert.equal(formatEntryTimestamp(null, now), "");

    assert.equal(buildUniqueCopyName("notes.nom", ["notes.nom"]), "notes copy.nom");
    assert.equal(
        buildUniqueCopyName("notes.nom", ["notes.nom", "notes copy.nom"]),
        "notes copy 2.nom"
    );
    assert.equal(buildUniqueCopyName("archive", ["archive"]), "archive copy");

    const zipEntry = { extension: "zip", isDir: false, name: "skills.zip", path: "skills.zip" };
    assert.equal(classifyFileCategory(zipEntry), "archive");
    assert.equal(formatFileKindLabel(zipEntry), "ZIP archive");

    const doc = new MockDocument();
    const uiDom = STRATOMICON_UI.dom;
    const smallIcon = createUiIcon(doc, uiDom, "folder", "sf-row-icon");
    assert.equal(smallIcon.tagName, "SVG");
    const docsIcon = createUiIcon(doc, uiDom, "documents", "sf-sidebar-icon");
    const fileFallbackIcon = createUiIcon(doc, uiDom, "unknown-token", "sf-sidebar-icon");
    assert.notEqual(docsIcon.children.length, fileFallbackIcon.children.length);
    const musicIcon = createUiIcon(doc, uiDom, "music", "sf-sidebar-icon");
    assert.equal(musicIcon.querySelectorAll("circle").length, 2);

    const folderPlaceholder = createPreviewPlaceholderSvg(
        doc,
        uiDom,
        { extension: "", isDir: true, name: "pdf-0.1.0", path: "pdf-0.1.0" },
        "tile"
    );
    assert.equal(folderPlaceholder.tagName, "SVG");

    const zipPlaceholder = createPreviewPlaceholderSvg(doc, uiDom, zipEntry, "preview");
    assert.equal(zipPlaceholder.tagName, "SVG");
    assert.ok(zipPlaceholder.textContent.includes("ZIP"));

    assert.equal(
        formatPluginError(new Error("Bad\x1b[31m\u202Epath")),
        "Bad[31mpath"
    );
    assert.equal(
        formatPluginError({ message: "Conflict\u202E on disk" }),
        "Conflict on disk"
    );
    assert.equal(formatPluginError("  Plain error\x00 "), "Plain error");
    assert.equal(formatPluginError(null), "Files operation failed.");
    assert.equal(formatPluginError("   "), "Files operation failed.");

    assert.equal(normalizePathForCompare("/home/stefan/", "system"), "/home/stefan");
    assert.equal(normalizePathForCompare("/", "system"), "/");
    assert.equal(normalizePathForCompare("c:\\Users\\Stefan\\", "system"), "C:/Users/Stefan");
    assert.equal(normalizePathForCompare("docs/", "vault"), "docs");

    assert.equal(isSameOrDescendantPath("/home/stefan/docs", "/home/stefan/docs", "system"), true);
    assert.equal(isSameOrDescendantPath("/home/stefan/docs", "/home/stefan/docs/sub", "system"), true);
    assert.equal(isSameOrDescendantPath("/home/stefan/docs", "/home/stefan/docs2", "system"), false);
    assert.equal(isSameOrDescendantPath("docs", "docs/sub", "vault"), true);
    assert.equal(isSameOrDescendantPath("docs", "docs2", "vault"), false);
    assert.equal(isSameOrDescendantPath("", "docs", "vault"), true);
});

test("path validators reject drive-relative, UNC, NTFS ADS, dot/space segments, Windows devices, and UTF-8 overflows", () => {
    // Non-string guards and bounded stripControlCharacters.
    assert.equal(extractLowercaseExtension(null), "");
    assert.equal(extractLowercaseExtension(undefined), "");
    assert.equal(extractLowercaseExtension(42), "");
    assert.equal(stripControlCharacters(null), "");
    assert.equal(stripControlCharacters(123), "");
    assert.equal(stripControlCharacters("abcdef", 3), "abc");
    assert.equal(stripControlCharacters("\x00\u202Eabcde", 3), "abc");
    assert.equal(stripControlCharacters("abc", 0), "");
    assert.equal(stripControlCharacters("abc", -1), "");

    // System path tightening: bare drive, UNC/verbatim, ADS, dot/space traversal, UTF-8 byte cap.
    assert.equal(isSafeSystemPath("C:"), false);
    assert.equal(isSafeSystemPath("C:relative"), false);
    assert.equal(isSafeSystemPath("C:\\"), true);
    assert.equal(isSafeSystemPath("C:/"), true);
    assert.equal(isSafeSystemPath("//server/share"), false);
    assert.equal(isSafeSystemPath("//?/C:/Windows"), false);
    assert.equal(isSafeSystemPath("C:\\Users\\file.txt:stream"), false);
    assert.equal(isSafeSystemPath("C:/Users/file.txt:ads"), false);
    assert.equal(isSafeSystemPath("/home/stefan/.. /etc"), false);
    assert.equal(isSafeSystemPath("/home/stefan/ . /etc"), false);
    assert.equal(isSafeSystemPath("/home/stefan/..."), false);
    assert.equal(isSafeSystemPath("/home/stefan/   /etc"), false);
    assert.equal(isSafeSystemPath("C:\\Users\\.. \\Windows"), false);
    assert.equal(isSafeSystemPath("/home/stefan/.local/share"), true);
    assert.equal(isSafeSystemPath(`/${"\u20AC".repeat(1365)}`), true); // 1 + 4095 = 4096 UTF-8 bytes.
    assert.equal(isSafeSystemPath(`/${"\u20AC".repeat(1366)}`), false); // 1 + 4098 = 4099 UTF-8 bytes.
    assert.equal(isSafeSystemPath(`/${"a".repeat(5000)}`), false);

    // Vault segments and single segments: trailing dots/spaces, stripped .stratomicon, reserved devices.
    assert.equal(isSafeVaultRelativePath("docs/file."), false);
    assert.equal(isSafeVaultRelativePath("docs/file "), false);
    assert.equal(isSafeVaultRelativePath("docs/.. /x"), false);
    assert.equal(isSafeVaultRelativePath("docs/..."), false);
    assert.equal(isSafeVaultRelativePath(".stratomicon./x"), false);
    assert.equal(isSafeVaultRelativePath(" .stratomicon/x"), false);
    assert.equal(isSafeVaultRelativePath("CON"), false);
    assert.equal(isSafeVaultRelativePath("docs/con.txt"), false);
    assert.equal(isSafeVaultRelativePath("docs/PRN"), false);
    assert.equal(isSafeVaultRelativePath("docs/aux.md"), false);
    assert.equal(isSafeVaultRelativePath("docs/NUL.tar.gz"), false);
    assert.equal(isSafeVaultRelativePath("docs/COM1"), false);
    assert.equal(isSafeVaultRelativePath("docs/com9.log"), false);
    assert.equal(isSafeVaultRelativePath("docs/LPT1"), false);
    assert.equal(isSafeVaultRelativePath("docs/lpt9.nom"), false);
    assert.equal(isSafeVaultRelativePath("docs/CON .txt"), false);
    assert.equal(isSafeVaultRelativePath("docs/console.js"), true);
    assert.equal(isSafeVaultRelativePath("docs/COM0.txt"), true);
    assert.equal(isSafeVaultRelativePath("docs/.nul"), true);

    // Single segments enforce Windows illegal characters and 255-byte UTF-8 cap.
    assert.equal(isSafeSingleSegment("file."), false);
    assert.equal(isSafeSingleSegment("file "), false);
    assert.equal(isSafeSingleSegment("CON"), false);
    assert.equal(isSafeSingleSegment("LPT4.txt"), false);
    assert.equal(isSafeSingleSegment("bad<name.txt"), false);
    assert.equal(isSafeSingleSegment("bad>name.txt"), false);
    assert.equal(isSafeSingleSegment('bad"name.txt'), false);
    assert.equal(isSafeSingleSegment("bad|name.txt"), false);
    assert.equal(isSafeSingleSegment("bad?name.txt"), false);
    assert.equal(isSafeSingleSegment("bad*name.txt"), false);
    assert.equal(isSafeSingleSegment("a".repeat(255)), true);
    assert.equal(isSafeSingleSegment("a".repeat(256)), false);
    assert.equal(isSafeSingleSegment("\u20AC".repeat(85)), true); // 255 UTF-8 bytes.
    assert.equal(isSafeSingleSegment("\u20AC".repeat(86)), false); // 258 UTF-8 bytes.
});

test("home expansion, breadcrumbs, comparison normalization, parent path, and unique copy naming handle edge cases", () => {
    // expandHomeShorthand preserves POSIX and Windows drive roots without double separators.
    assert.equal(expandHomeShorthand("~", "/", "/"), "/");
    assert.equal(expandHomeShorthand("~/etc/hosts", "/", "/"), "/etc/hosts");
    assert.equal(expandHomeShorthand("~", "C:\\", "\\"), "C:\\");
    assert.equal(expandHomeShorthand("~\\Work", "C:\\", "\\"), "C:\\Work");
    assert.equal(expandHomeShorthand("~/Work", "C:/", "/"), "C:/Work");
    assert.equal(expandHomeShorthand("~/", "/home/stefan/", "/"), "/home/stefan");

    // buildBreadcrumbSegments expands ~, preserves C:\ home root, and matches Windows home case-insensitively.
    const tildeCrumbs = buildBreadcrumbSegments("~/Documents/Specs", {
        homePath: "/home/stefan",
        mode: "system",
        separator: "/",
    });
    assert.deepEqual(tildeCrumbs, [
        { label: "~", path: "/home/stefan" },
        { label: "Documents", path: "/home/stefan/Documents" },
        { label: "Specs", path: "/home/stefan/Documents/Specs" },
    ]);

    const driveRootHomeCrumbs = buildBreadcrumbSegments("C:\\Work\\Docs", {
        homePath: "C:\\",
        mode: "system",
        separator: "\\",
    });
    assert.deepEqual(driveRootHomeCrumbs, [
        { label: "~", path: "C:\\" },
        { label: "Work", path: "C:\\Work" },
        { label: "Docs", path: "C:\\Work\\Docs" },
    ]);

    const winCaseCrumbs = buildBreadcrumbSegments("c:/users/stefan/Pictures", {
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        separator: "\\",
    });
    assert.deepEqual(winCaseCrumbs, [
        { label: "~", path: "C:\\Users\\Stefan" },
        { label: "Pictures", path: "C:\\Users\\Stefan\\Pictures" },
    ]);

    // Consecutive slash collapse and case-insensitive Windows matching preserving original child casing.
    assert.equal(normalizePathForCompare("/home//stefan///docs/", "system"), "/home/stefan/docs");
    assert.equal(normalizePathForCompare("c:\\\\Users//Stefan\\", "system"), "C:/Users/Stefan");
    assert.equal(normalizePathForCompare("docs//specs//", "vault"), "docs/specs");
    assert.equal(resolveImmediateChildPath("work//B///sub", "work/", "vault"), "work/B");
    assert.equal(
        resolveImmediateChildPath("c:/users/stefan/MyDocs/Sub", "C:\\Users\\Stefan", "system", "\\"),
        "C:\\Users\\Stefan\\MyDocs"
    );
    assert.equal(isSameOrDescendantPath("C:\\Users\\Stefan", "c:/users/stefan", "system", "\\"), true);

    // getParentPath strips trailing vault slashes before slicing.
    assert.equal(getParentPath("docs/", "vault"), "");
    assert.equal(getParentPath("docs/specs/", "vault"), "docs");
    assert.equal(getParentPath("/", "vault"), null);

    // buildUniqueCopyName supports alreadyLowercaseSet, probes deterministically past 999, and bounds UTF-8 bytes.
    const preLowered = new Set(["notes.nom", "notes copy.nom"]);
    assert.equal(
        buildUniqueCopyName("notes.nom", preLowered, { alreadyLowercaseSet: true }),
        "notes copy 2.nom"
    );

    const saturated = new Set(["notes.nom", "notes copy.nom"]);
    for (let counter = 2; counter <= 999; counter += 1) {
        saturated.add(`notes copy ${counter}.nom`);
    }
    const copy1000 = buildUniqueCopyName("notes.nom", saturated, { alreadyLowercaseSet: true });
    assert.equal(copy1000, "notes copy 1000.nom");
    saturated.add(copy1000.toLowerCase());
    const copy1001 = buildUniqueCopyName("notes.nom", saturated, { alreadyLowercaseSet: true });
    assert.equal(copy1001, "notes copy 1001.nom");

    const encoder = new TextEncoder();
    const longAsciiCopy = buildUniqueCopyName(`${"a".repeat(250)}.nom`, []);
    assert.ok(encoder.encode(longAsciiCopy).length <= 255);
    assert.ok(longAsciiCopy.endsWith(" copy.nom"));

    const longEmojiCopy = buildUniqueCopyName(`${"\u{1F525}".repeat(64)}.txt`, []);
    assert.ok(encoder.encode(longEmojiCopy).length <= 255);
    assert.ok(longEmojiCopy.endsWith(" copy.txt"));
    assert.equal(isSafeSingleSegment(longEmojiCopy), true);
});

test("model formatters, sorting, root-relative search filter, frozen sets, and icon badges handle edge cases", () => {
    // Timestamp edge cases and zero-padded short year.
    assert.equal(formatDetailedTimestamp(Number.MAX_SAFE_INTEGER), "Unavailable");
    assert.equal(formatDetailedTimestamp(NaN), "Unavailable");
    assert.equal(formatEntryTimestamp(Number.MAX_SAFE_INTEGER, Date.now()), "");
    const year2005 = new Date(2005, 3, 7, 9, 5, 0).getTime();
    const year2026 = new Date(2026, 11, 6, 12, 0, 0).getTime();
    assert.equal(formatEntryTimestamp(year2005, year2026), "4/7/05");
    assert.equal(formatEntryTimestamp(year2005, Number.NaN), "4/7/05");
    assert.equal(formatEntryTimestamp(year2005, Number.MAX_SAFE_INTEGER), "4/7/05");
    assert.equal(formatDetailedTimestamp(year2005), "4/7/05 9:05 AM");

    // Fractional folder counts floor before singular/empty checks.
    assert.equal(formatFolderItemCount(0.6), "Empty");
    assert.equal(formatFolderItemCount(1.8), "1 item");
    assert.equal(formatFolderItemCount(2.9), "2 items");
    assert.equal(formatFolderItemCount(-1), "");
    assert.equal(formatFolderItemCount(Number.NaN), "");

    // Sorting handles negative/NaN sizeBytes and negative vs missing timestamps with strict weak ordering.
    const mixedEntries = [
        { extension: "txt", isDir: false, modifiedAtMs: null, name: "missing-time.txt", path: "missing-time.txt", sizeBytes: Number.NaN },
        { extension: "txt", isDir: false, modifiedAtMs: -5000, name: "older-pre-epoch.txt", path: "older-pre-epoch.txt", sizeBytes: -50 },
        { extension: "txt", isDir: false, modifiedAtMs: -1000, name: "newer-pre-epoch.txt", path: "newer-pre-epoch.txt", sizeBytes: 100 },
        { extension: "txt", isDir: false, modifiedAtMs: 2000, name: "post-epoch.txt", path: "post-epoch.txt", sizeBytes: 500 },
        { extension: "txt", isDir: false, modifiedAtMs: Number.POSITIVE_INFINITY, name: "inf-time.txt", path: "inf-time.txt", sizeBytes: Number.POSITIVE_INFINITY },
    ];
    assert.deepEqual(
        sortEntries(mixedEntries, { foldersFirst: false, sortBy: "newest" }).map((item) => item.name),
        ["post-epoch.txt", "newer-pre-epoch.txt", "older-pre-epoch.txt", "inf-time.txt", "missing-time.txt"]
    );
    assert.deepEqual(
        sortEntries(mixedEntries, { foldersFirst: false, sortBy: "oldest" }).map((item) => item.name),
        ["older-pre-epoch.txt", "newer-pre-epoch.txt", "post-epoch.txt", "inf-time.txt", "missing-time.txt"]
    );
    assert.deepEqual(
        sortEntries(mixedEntries, { foldersFirst: false, sortBy: "size" }).map((item) => item.name),
        ["post-epoch.txt", "newer-pre-epoch.txt", "inf-time.txt", "missing-time.txt", "older-pre-epoch.txt"]
    );
    assert.deepEqual(sortEntries([], { sortBy: "name" }), []);
    assert.deepEqual(sortEntries([mixedEntries[0]], { sortBy: "kind" }).map((item) => item.name), ["missing-time.txt"]);

    // Search filter excludes ancestor rootPath prefix and never matches across synthetic name+path join.
    const stefanQuery = parseSearchQuery("stefan");
    const homeFile = { extension: "txt", isDir: false, name: "notes.txt", path: "/home/stefan/notes.txt" };
    const nestedFile = { extension: "txt", isDir: false, name: "readme.txt", path: "/home/stefan/docs/readme.txt" };
    assert.equal(matchesSearchFilter(homeFile, stefanQuery, "/home/stefan"), false);
    assert.equal(matchesSearchFilter(nestedFile, parseSearchQuery("docs"), "/home/stefan"), true);

    const winFile = { extension: "txt", isDir: false, name: "plan.txt", path: "c:\\users\\stefan\\Work\\plan.txt" };
    assert.equal(matchesSearchFilter(winFile, stefanQuery, "C:\\Users\\Stefan"), false);
    assert.equal(matchesSearchFilter(winFile, parseSearchQuery("work"), "C:\\Users\\Stefan"), true);

    const vaultFile = { extension: "md", isDir: false, name: "readme.md", path: "docs/readme.md" };
    assert.equal(matchesSearchFilter(vaultFile, parseSearchQuery("docs"), "docs"), false);

    const syntheticTarget = { extension: "txt", isDir: false, name: "a.txt", path: "b/a.txt" };
    assert.equal(matchesSearchFilter(syntheticTarget, parseSearchQuery("a.txt b")), false);

    // VALID_SORT_FIELDS and VALID_VIEW_MODES are immutable facades with .has() and iteration.
    assert.equal(VALID_SORT_FIELDS.has("name"), true);
    assert.equal(VALID_VIEW_MODES.has("grid"), true);
    assert.equal(Object.isFrozen(VALID_SORT_FIELDS), true);
    assert.equal(Object.isFrozen(VALID_VIEW_MODES), true);
    assert.equal(typeof VALID_SORT_FIELDS.add, "undefined");
    assert.equal(typeof VALID_VIEW_MODES.clear, "undefined");
    assert.deepEqual([...VALID_VIEW_MODES], ["list", "grid"]);
    assert.equal(VALID_VIEW_MODES.has("columns"), false);
    assert.equal(normalizeViewMode("columns"), "list");

    // Bounded search query and error formatting handle massive inputs cleanly.
    const giantError = formatPluginError(`${"x".repeat(50_000)}`);
    assert.equal(giantError.length, 240);
    const giantQuery = parseSearchQuery(`${"q".repeat(50_000)}`);
    assert.equal(giantQuery.raw.length, 160);

    // SVG placeholder badge strips control/BiDi chars, handles dot-only extensions, and guards non-strings.
    const doc = new MockDocument();
    const uiDom = STRATOMICON_UI.dom;
    const dotExtSvg = createPreviewPlaceholderSvg(doc, uiDom, { extension: "...", isDir: false, name: "archive.zip" }, "tile");
    assert.ok(dotExtSvg.textContent.includes("ZIP"));
    const bidiExtSvg = createPreviewPlaceholderSvg(
        doc,
        uiDom,
        { extension: "\u202E..png\x00", isDir: false, name: "other.txt" },
        "tile"
    );
    assert.ok(bidiExtSvg.textContent.includes("PNG"));
    assert.equal(bidiExtSvg.textContent.includes("\u202E"), false);
    const nonStringSvg = createPreviewPlaceholderSvg(doc, uiDom, { extension: null, isDir: false, name: 123 }, "tile");
    assert.ok(nonStringSvg.textContent.includes("FILE"));
    assert.ok(nonStringSvg.querySelectorAll("path, polyline, rect, line, circle, polygon").length > 0);
    const rowIcon = createEntryRowIcon(doc, uiDom, { extension: "pdf", isDir: false, name: "doc.pdf" }, "sf-extra");
    assert.equal(rowIcon.tagName, "SVG");

    // Exhaustive category/kind labels, file sizes, location titles, and non-home breadcrumbs.
    assert.equal(formatFileKindLabel({ isDir: true, name: "dir" }), "Folder");
    assert.equal(formatFileKindLabel({ extension: "nom", isDir: false, name: "a.nom" }), "NOM document");
    assert.equal(formatFileKindLabel({ extension: "pdf", isDir: false, name: "a.pdf" }), "PDF document");
    assert.equal(formatFileKindLabel({ extension: "png", isDir: false, name: "a.png" }), "PNG image");
    assert.equal(formatFileKindLabel({ extension: "mp3", isDir: false, name: "a.mp3" }), "MP3 audio");
    assert.equal(formatFileKindLabel({ extension: "mp4", isDir: false, name: "a.mp4" }), "MP4 video");
    assert.equal(formatFileKindLabel({ extension: "js", isDir: false, name: "a.js" }), "JS source");
    assert.equal(formatFileKindLabel({ extension: "md", isDir: false, name: "a.md" }), "MD text");
    assert.equal(formatFileKindLabel({ extension: "xyz", isDir: false, name: "a.xyz" }), "XYZ file");
    assert.equal(formatFileKindLabel({ extension: "", isDir: false, name: "LICENSE" }), "File");

    assert.equal(formatFileSize(-5), "0 B");
    assert.equal(formatFileSize(Number.NaN), "0 B");
    assert.equal(formatFileSize(2 * 1024 * 1024), "2.0 MB");
    assert.equal(formatFileSize(3 * 1024 * 1024 * 1024), "3.0 GB");

    assert.equal(extractLocationTitle({ kind: "recents" }), "Recents");
    assert.equal(extractLocationTitle({ kind: "trash" }), "Trash");
    assert.equal(extractLocationTitle({ kind: "directory", path: "/" }), "/");
    assert.equal(extractLocationTitle({ kind: "directory", path: "C:\\" }), "C:\\");
    assert.equal(extractLocationTitle({ kind: "directory", path: "/home/stefan/Work" }), "Work");

    const etcCrumbs = buildBreadcrumbSegments("/etc/hosts", { homePath: "/home/stefan", mode: "system" });
    assert.deepEqual(etcCrumbs.map((crumb) => crumb.label), ["/", "etc", "hosts"]);
    const otherDriveCrumbs = buildBreadcrumbSegments("D:\\Projects\\App", {
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        separator: "\\",
    });
    assert.deepEqual(otherDriveCrumbs.map((crumb) => crumb.label), ["D:\\", "Projects", "App"]);

    // Oversized extension truncation and multibyte UTF-8 truncation keep copy names <= 255 bytes.
    const hugeExtCopy = buildUniqueCopyName(`a.${"e".repeat(254)}`, []);
    assert.ok(new TextEncoder().encode(hugeExtCopy).length <= 255);
    assert.equal(hugeExtCopy.startsWith(" "), false);
    const twoThreeByteCopy = buildUniqueCopyName(`${"é".repeat(40)}${"中".repeat(60)}.txt`, []);
    assert.ok(new TextEncoder().encode(twoThreeByteCopy).length <= 255);
});

test("STRAT-UIKIT location, view-state, and history-focus helpers normalize and isolate explorer state", () => {
    const dirLoc = createExplorerLocation({ kind: "directory", path: "/home/stefan/docs" }, "Home");
    assert.deepEqual(dirLoc, {
        data: { path: "/home/stefan/docs" },
        icon: null,
        key: "/home/stefan/docs",
        kind: "directory",
        title: "docs",
        tooltip: "/home/stefan/docs",
    });
    assert.equal(getLocationPath(dirLoc), "/home/stefan/docs");
    assert.equal(getLocationPath({ kind: "directory", key: "notes/work" }), "notes/work");
    assert.equal(getLocationPath({ kind: "directory", path: "legacy/path" }), "legacy/path");

    const recentsLoc = createExplorerLocation({ kind: "recents" }, "Home");
    assert.equal(recentsLoc.key, "recents");
    assert.equal(recentsLoc.title, "Recents");
    assert.equal(getLocationPath(recentsLoc), "");

    const initialState = createExplorerViewState();
    initialState.expandedDirs.add("/home/stefan/docs");
    initialState.searchOpen = true;
    initialState.searchQuery = "ext:md";
    initialState.viewMode = "grid";

    const clonedState = cloneExplorerViewState(initialState);
    assert.notEqual(clonedState.expandedDirs, initialState.expandedDirs);
    assert.equal(clonedState.expandedDirs.has("/home/stefan/docs"), true);
    assert.equal(clonedState.searchOpen, true);
    assert.equal(clonedState.searchQuery, "ext:md");
    assert.equal(clonedState.viewMode, "grid");
    assert.equal(cloneExplorerViewState({ viewMode: "invalid" }).viewMode, null);

    const navigation = createWindowNavigation(dirLoc, {
        createViewState: () => createExplorerViewState(),
    });
    assert.equal(getExplorerViewState(navigation).expandedDirs instanceof Set, true);
    assert.equal(getFocusPath(navigation), null);

    setFocusPath(navigation, "/home/stefan/docs/a.md");
    assert.equal(getFocusPath(navigation), "/home/stefan/docs/a.md");
    setFocusPath(navigation, "");
    assert.equal(getFocusPath(navigation), null);
});

test("extractBasename and O(1) visible-row state index handle indexed lookups and synthetic fallbacks", () => {
    assert.equal(extractBasename(""), "");
    assert.equal(extractBasename(null), "");
    assert.equal(extractBasename("/"), "/");
    assert.equal(extractBasename("///"), "/");
    assert.equal(extractBasename("/home/stefan/docs/"), "docs");
    assert.equal(extractBasename("C:\\Users\\Stefan\\"), "Stefan");
    assert.equal(extractBasename("notes.nom"), "notes.nom");

    const state = createInitialExplorerState(STRATOMICON_UI);
    const paneState = state.pane;
    const entryA = { isDir: false, name: "a.txt", path: "/dir/a.txt" };
    const entryB = { isDir: true, name: "sub", path: "/dir/sub" };
    const rows = [
        { depth: 0, entry: entryA, expanded: false },
        { depth: 0, entry: entryB, expanded: false },
    ];
    const rowIds = indexVisibleRows(paneState, rows);
    assert.deepEqual(rowIds, ["/dir/a.txt", "/dir/sub"]);
    assert.equal(getVisibleRowIds(paneState), rowIds, "indexed getVisibleRowIds returns cached array without realloc");
    assert.equal(findVisibleEntry(paneState, "/dir/sub"), entryB);
    assert.equal(findVisibleEntry(paneState, "/dir/missing"), null);

    // Single selection resolves in O(1) via findVisibleEntry.
    paneState.selection.selectedIds = new Set(["/dir/b-missing"]);
    assert.deepEqual(getSelectedEntries(state), []);
    paneState.selection.selectedIds = new Set(["/dir/sub"]);
    assert.deepEqual(getSelectedEntries(state), [entryB]);

    // Multi-selection preserves visible row order.
    paneState.selection.selectedIds = new Set(["/dir/sub", "/dir/a.txt"]);
    assert.deepEqual(getSelectedEntries(state), [entryA, entryB]);

    // Direct replacement of visibleRows (as in synthetic test mocks) falls back safely without stale cache hits.
    const entryC = { isDir: false, name: "c.txt", path: "/dir/c.txt" };
    paneState.visibleRows = [{ depth: 0, entry: entryC, expanded: false }];
    assert.deepEqual(getVisibleRowIds(paneState), ["/dir/c.txt"]);
    assert.equal(findVisibleEntry(paneState, "/dir/c.txt"), entryC);
    assert.equal(findVisibleEntry(paneState, "/dir/a.txt"), null);
    paneState.selection.selectedIds = new Set(["/dir/c.txt"]);
    assert.deepEqual(getSelectedEntries(state), [entryC]);
});

test("natural numeric sorting and explicit asc/desc sortDirection work across all 5 sort fields", () => {
    // Re-exports from file_browser_model.js match file_browser_sort.js identity.
    assert.equal(sortEntries, sortModule.sortEntries);
    assert.equal(classifyFileCategory, sortModule.classifyFileCategory);
    assert.equal(VALID_SORT_DIRECTIONS, sortModule.VALID_SORT_DIRECTIONS);
    assert.equal(VALID_SORT_FIELDS, sortModule.VALID_SORT_FIELDS);
    assert.equal(Object.isFrozen(VALID_SORT_DIRECTIONS), true);
    assert.equal(VALID_SORT_DIRECTIONS.has("asc"), true);
    assert.equal(VALID_SORT_DIRECTIONS.has("desc"), true);
    assert.equal(VALID_SORT_DIRECTIONS.has("up"), false);
    assert.equal(typeof VALID_SORT_DIRECTIONS.add, "undefined");
    assert.deepEqual([...VALID_SORT_DIRECTIONS], ["asc", "desc"]);

    // Direction helpers and normalization.
    assert.equal(defaultSortDirectionForField("name"), "asc");
    assert.equal(defaultSortDirectionForField("kind"), "asc");
    assert.equal(defaultSortDirectionForField("oldest"), "asc");
    assert.equal(defaultSortDirectionForField("newest"), "desc");
    assert.equal(defaultSortDirectionForField("size"), "desc");
    assert.equal(normalizeSortField("size"), "size");
    assert.equal(normalizeSortField("unknown"), "name");
    assert.equal(normalizeSortDirection("desc", "name"), "desc");
    assert.equal(normalizeSortDirection("asc", "newest"), "asc");
    assert.equal(normalizeSortDirection(undefined, "newest"), "desc");
    assert.equal(normalizeSortDirection("bogus", "size"), "desc");
    assert.equal(normalizeSortDirection(null, "name"), "asc");
    assert.equal(toggleSortDirection("asc"), "desc");
    assert.equal(toggleSortDirection("desc"), "asc");
    assert.equal(toggleSortDirection(undefined), "asc");

    // Natural alphanumeric ordering: file1, file2, file10, img_02, img_10.
    const naturalSample = [
        { extension: "txt", isDir: false, name: "file10.txt", path: "file10.txt" },
        { extension: "txt", isDir: false, name: "file2.txt", path: "file2.txt" },
        { extension: "png", isDir: false, name: "img_10.png", path: "img_10.png" },
        { extension: "txt", isDir: false, name: "file1.txt", path: "file1.txt" },
        { extension: "png", isDir: false, name: "img_02.png", path: "img_02.png" },
    ];
    assert.deepEqual(
        sortEntries(naturalSample, { foldersFirst: false, sortBy: "name" }).map((item) => item.name),
        ["file1.txt", "file2.txt", "file10.txt", "img_02.png", "img_10.png"]
    );
    assert.deepEqual(
        sortEntries(naturalSample, { foldersFirst: false, sortBy: "name", sortDirection: "desc" }).map((item) => item.name),
        ["img_10.png", "img_02.png", "file10.txt", "file2.txt", "file1.txt"]
    );

    // Deterministic tie-breakers when collator treats names as equal (img_02 vs img_2, same name different paths).
    const tieEntries = [
        { extension: "png", isDir: false, name: "img_2.png", path: "b/img_2.png" },
        { extension: "png", isDir: false, name: "img_02.png", path: "a/img_02.png" },
        { extension: "png", isDir: false, name: "img_02.png", path: "b/img_02.png" },
    ];
    assert.deepEqual(
        sortEntries(tieEntries, { foldersFirst: false, sortBy: "name", sortDirection: "asc" }).map((item) => item.path),
        ["a/img_02.png", "b/img_02.png", "b/img_2.png"]
    );
    assert.deepEqual(
        sortEntries(tieEntries, { foldersFirst: false, sortBy: "name", sortDirection: "desc" }).map((item) => item.path),
        ["b/img_2.png", "a/img_02.png", "b/img_02.png"]
    );

    // foldersFirst keeps folders before files regardless of asc/desc across all fields.
    const mixedKindEntries = [
        { extension: "png", isDir: false, modifiedAtMs: 1000, name: "img2.png", path: "img2.png", sizeBytes: 100 },
        { extension: "png", isDir: false, modifiedAtMs: 5000, name: "img10.png", path: "img10.png", sizeBytes: 500 },
        { extension: "js", isDir: false, modifiedAtMs: 3000, name: "app.js", path: "app.js", sizeBytes: 300 },
        { extension: "", isDir: true, modifiedAtMs: 2000, name: "folder10", path: "folder10", sizeBytes: 0 },
        { extension: "", isDir: true, modifiedAtMs: 4000, name: "folder2", path: "folder2", sizeBytes: 0 },
    ];
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: true, sortBy: "name", sortDirection: "desc" }).map((item) => item.name),
        ["folder10", "folder2", "img10.png", "img2.png", "app.js"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: true, sortBy: "kind", sortDirection: "asc" }).map((item) => item.name),
        ["folder2", "folder10", "app.js", "img2.png", "img10.png"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: true, sortBy: "kind", sortDirection: "desc" }).map((item) => item.name),
        ["folder10", "folder2", "img10.png", "img2.png", "app.js"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: true, sortBy: "size", sortDirection: "asc" }).map((item) => item.name),
        ["folder2", "folder10", "img2.png", "app.js", "img10.png"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: true, sortBy: "size", sortDirection: "desc" }).map((item) => item.name),
        ["folder2", "folder10", "img10.png", "app.js", "img2.png"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: false, sortBy: "kind", sortDirection: "asc" }).map((item) => item.name),
        ["app.js", "folder2", "folder10", "img2.png", "img10.png"]
    );
    assert.deepEqual(
        sortEntries(mixedKindEntries, { foldersFirst: false, sortBy: "kind", sortDirection: "desc" }).map((item) => item.name),
        ["img10.png", "img2.png", "folder10", "folder2", "app.js"]
    );

    // Missing/non-finite timestamps always sort after valid timestamps in both asc and desc for newest and oldest.
    const timedEntries = [
        { extension: "txt", isDir: false, modifiedAtMs: null, name: "no-time-b.txt", path: "no-time-b.txt" },
        { extension: "txt", isDir: false, modifiedAtMs: 1000, name: "t1.txt", path: "t1.txt" },
        { extension: "txt", isDir: false, modifiedAtMs: Number.NaN, name: "no-time-a.txt", path: "no-time-a.txt" },
        { extension: "txt", isDir: false, modifiedAtMs: 3000, name: "t3.txt", path: "t3.txt" },
        { extension: "txt", isDir: false, modifiedAtMs: 2000, name: "t2.txt", path: "t2.txt" },
    ];
    assert.deepEqual(
        sortEntries(timedEntries, { foldersFirst: false, sortBy: "newest", sortDirection: "desc" }).map((item) => item.name),
        ["t3.txt", "t2.txt", "t1.txt", "no-time-a.txt", "no-time-b.txt"]
    );
    assert.deepEqual(
        sortEntries(timedEntries, { foldersFirst: false, sortBy: "newest", sortDirection: "asc" }).map((item) => item.name),
        ["t1.txt", "t2.txt", "t3.txt", "no-time-a.txt", "no-time-b.txt"]
    );
    assert.deepEqual(
        sortEntries(timedEntries, { foldersFirst: false, sortBy: "oldest", sortDirection: "asc" }).map((item) => item.name),
        ["t1.txt", "t2.txt", "t3.txt", "no-time-a.txt", "no-time-b.txt"]
    );
    assert.deepEqual(
        sortEntries(timedEntries, { foldersFirst: false, sortBy: "oldest", sortDirection: "desc" }).map((item) => item.name),
        ["t3.txt", "t2.txt", "t1.txt", "no-time-a.txt", "no-time-b.txt"]
    );
});

test("normalizeConfigOptions validates sort_direction and session restoration fields safely", () => {
    assert.equal(OPTION_SORT_DIRECTION, "sort_direction");
    assert.equal(OPTION_RESTORE_SESSION, "restore_session");
    assert.equal(OPTION_SESSION_PATH, "session_path");

    // Non-object inputs return defaults.
    const emptyDefaults = normalizeConfigOptions(null);
    assert.equal(emptyDefaults.sortBy, "name");
    assert.equal(emptyDefaults.sortDirection, "asc");
    assert.equal(emptyDefaults.restoreSession, false);
    assert.equal(emptyDefaults.sessionPath, null);
    assert.deepEqual(normalizeConfigOptions(["invalid"]), emptyDefaults);

    // Missing sort_direction derives default from sort_by.
    assert.equal(normalizeConfigOptions({ sort_by: "newest" }).sortDirection, "desc");
    assert.equal(normalizeConfigOptions({ sort_by: "size" }).sortDirection, "desc");
    assert.equal(normalizeConfigOptions({ sort_by: "oldest" }).sortDirection, "asc");
    assert.equal(normalizeConfigOptions({ sort_by: "kind" }).sortDirection, "asc");
    assert.equal(normalizeConfigOptions({ sort_by: "name" }).sortDirection, "asc");

    // Explicit valid sort_direction overrides field default; invalid value falls back to field default.
    assert.equal(normalizeConfigOptions({ sort_by: "newest", sort_direction: "asc" }).sortDirection, "asc");
    assert.equal(normalizeConfigOptions({ sort_by: "name", sort_direction: "desc" }).sortDirection, "desc");
    assert.equal(normalizeConfigOptions({ sort_by: "size", sort_direction: "sideways" }).sortDirection, "desc");

    // Valid session paths (vault, Linux, Windows, exact 512-char boundary).
    const maxLenSystemPath = `/${"a".repeat(511)}`;
    assert.equal(maxLenSystemPath.length, 512);
    const validSession = normalizeConfigOptions({
        restore_session: true,
        session_path: "/home/stefan/Development",
        sort_by: "name",
        sort_direction: "desc",
    });
    assert.equal(validSession.restoreSession, true);
    assert.equal(validSession.sessionPath, "/home/stefan/Development");
    assert.equal(validSession.sortDirection, "desc");

    assert.equal(normalizeConfigOptions({ session_path: "docs/specs" }).sessionPath, "docs/specs");
    assert.equal(normalizeConfigOptions({ session_path: "C:\\Users\\Stefan\\Documents" }).sessionPath, "C:\\Users\\Stefan\\Documents");
    assert.equal(normalizeConfigOptions({ session_path: maxLenSystemPath }).sessionPath, maxLenSystemPath);

    // Rejects traversal, >512-char, empty, control/BiDi, .stratomicon, non-string, and inherited prototype keys.
    const oversizedSystemPath = `/${"a".repeat(512)}`;
    assert.equal(oversizedSystemPath.length, 513);
    assert.equal(normalizeConfigOptions({ session_path: "../escape" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: "/home/stefan/../etc" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: "C:\\Users\\..\\Windows" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: ".stratomicon/config.nom" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: "/home/stefan/\u202Eevil" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: "" }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: oversizedSystemPath }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: 12345 }).sessionPath, null);

    const inheritedProto = {
        restore_session: true,
        session_path: "/home/stefan",
        sort_direction: "desc",
    };
    const inheritedConfig = Object.create(inheritedProto);
    const normalizedInherited = normalizeConfigOptions(inheritedConfig);
    assert.equal(normalizedInherited.restoreSession, false);
    assert.equal(normalizedInherited.sessionPath, null);
    assert.equal(normalizedInherited.sortDirection, "asc");

    const pollutedPayload = JSON.parse(
        '{"__proto__":{"pollutedSession":true},"constructor":{"prototype":{"pollutedCtor":true}},"restore_session":true,"session_path":"docs"}'
    );
    const normalizedPolluted = normalizeConfigOptions(pollutedPayload);
    assert.equal(normalizedPolluted.restoreSession, true);
    assert.equal(normalizedPolluted.sessionPath, "docs");
    assert.equal(({}).pollutedSession, undefined);
    assert.equal(({}).pollutedCtor, undefined);
});

test("computeEntryDisplaySubpath and computeSearchRelativePath format directory and Recents subpaths", () => {
    const linuxCaps = { homeLabel: "~", homePath: "/home/stefan", mode: "system", pathSeparator: "/" };
    const winCaps = { homeLabel: "~", homePath: "C:\\Users\\Stefan", mode: "system", pathSeparator: "\\" };
    const vaultCaps = { homeLabel: "Vault", homePath: "", mode: "vault", pathSeparator: "/" };

    assert.equal(computeSearchRelativePath("/home/stefan/docs/sub/a.txt", "/home/stefan"), "docs/sub/a.txt");
    assert.equal(computeSearchRelativePath("docs/sub/a.txt", "docs"), "sub/a.txt");

    // Directory search: direct child returns "", nested returns parent path relative to root.
    const linuxRoot = { data: { path: "/home/stefan" }, kind: "directory" };
    assert.equal(computeEntryDisplaySubpath({ path: "/home/stefan/a.txt" }, linuxRoot, linuxCaps), "");
    assert.equal(computeEntryDisplaySubpath({ path: "/home/stefan/docs/sub/a.txt" }, linuxRoot, linuxCaps), "docs/sub");
    assert.equal(computeEntryDisplaySubpath({ path: "/home/stefan" }, linuxRoot, linuxCaps), "");
    assert.equal(computeEntryDisplaySubpath({ path: "/etc" }, { data: { path: "/" }, kind: "directory" }, linuxCaps), "");
    assert.equal(
        computeEntryDisplaySubpath({ path: "/etc/nginx/nginx.conf" }, { data: { path: "/" }, kind: "directory" }, linuxCaps),
        "etc/nginx"
    );

    const winRoot = { data: { path: "C:\\Users\\Stefan" }, kind: "directory" };
    assert.equal(computeEntryDisplaySubpath({ path: "C:\\Users\\Stefan\\a.txt" }, winRoot, winCaps), "");
    assert.equal(
        computeEntryDisplaySubpath({ path: "c:\\users\\stefan\\Docs\\Sub\\a.txt" }, winRoot, winCaps),
        "Docs/Sub"
    );
    assert.equal(
        computeEntryDisplaySubpath({ path: "C:\\Work\\Sub\\a.txt" }, { data: { path: "C:\\" }, kind: "directory" }, winCaps),
        "Work/Sub"
    );
    assert.equal(
        computeEntryDisplaySubpath({ path: "C:\\a.txt" }, { data: { path: "C:\\" }, kind: "directory" }, winCaps),
        ""
    );

    const vaultRoot = { data: { path: "" }, kind: "directory" };
    const vaultDocs = { data: { path: "docs" }, kind: "directory" };
    assert.equal(computeEntryDisplaySubpath({ path: "readme.md" }, vaultRoot, vaultCaps), "");
    assert.equal(computeEntryDisplaySubpath({ path: "docs/sub/readme.md" }, vaultRoot, vaultCaps), "docs/sub");
    assert.equal(computeEntryDisplaySubpath({ path: "docs/readme.md" }, vaultDocs, vaultCaps), "");
    assert.equal(computeEntryDisplaySubpath({ path: "docs/sub/readme.md" }, vaultDocs, vaultCaps), "sub");

    // Recents: collapses homePath to capabilities.homeLabel in system mode, parent folder in vault mode.
    const recentsLoc = { kind: "recents" };
    assert.equal(computeEntryDisplaySubpath({ path: "/home/stefan/notes.txt" }, recentsLoc, linuxCaps), "~");
    assert.equal(
        computeEntryDisplaySubpath({ path: "/home/stefan/Documents/Work/plan.md" }, recentsLoc, linuxCaps),
        "~/Documents/Work"
    );
    assert.equal(
        computeEntryDisplaySubpath({ path: "/home/stefan2/notes.txt" }, recentsLoc, linuxCaps),
        "/home/stefan2"
    );
    assert.equal(computeEntryDisplaySubpath({ path: "/etc/hosts" }, recentsLoc, linuxCaps), "/etc");
    assert.equal(computeEntryDisplaySubpath({ path: "/swapfile" }, recentsLoc, linuxCaps), "/");

    assert.equal(computeEntryDisplaySubpath({ path: "C:\\Users\\Stefan\\notes.txt" }, recentsLoc, winCaps), "~");
    assert.equal(
        computeEntryDisplaySubpath({ path: "c:\\users\\stefan\\Documents\\Work\\plan.txt" }, recentsLoc, winCaps),
        "~\\Documents\\Work"
    );
    assert.equal(
        computeEntryDisplaySubpath({ path: "D:\\Projects\\plan.txt" }, recentsLoc, winCaps),
        "D:\\Projects"
    );

    assert.equal(computeEntryDisplaySubpath({ path: "docs/specs/plan.md" }, recentsLoc, vaultCaps), "docs/specs");
    assert.equal(computeEntryDisplaySubpath({ path: "readme.md" }, recentsLoc, vaultCaps), "");

    // Trash, unknown locations, or missing paths return "".
    assert.equal(computeEntryDisplaySubpath({ path: "/home/stefan/a.txt" }, { kind: "trash" }, linuxCaps), "");
    assert.equal(computeEntryDisplaySubpath({ path: "" }, recentsLoc, linuxCaps), "");
    assert.equal(computeEntryDisplaySubpath(null, linuxRoot, linuxCaps), "");
});

test("splitHighlightSegments highlights single, multiple, multi-token, overlapping, XSS, and capped matches", () => {
    // Empty inputs and extension-only queries.
    assert.deepEqual(splitHighlightSegments("", "foo"), []);
    assert.deepEqual(splitHighlightSegments(null, "foo"), []);
    assert.deepEqual(splitHighlightSegments("report.pdf", ""), [{ match: false, text: "report.pdf" }]);
    assert.deepEqual(splitHighlightSegments("report.pdf", "   "), [{ match: false, text: "report.pdf" }]);
    assert.deepEqual(splitHighlightSegments("report.pdf", "ext:pdf"), [{ match: false, text: "report.pdf" }]);

    // Single case-insensitive match and ext: filter stripping.
    assert.deepEqual(splitHighlightSegments("Annual_Report.pdf", "REPORT ext:pdf"), [
        { match: false, text: "Annual_" },
        { match: true, text: "Report" },
        { match: false, text: ".pdf" },
    ]);

    // Multiple occurrences and adjacent range merging.
    assert.deepEqual(splitHighlightSegments("foo-bar-FOO", "foo"), [
        { match: true, text: "foo" },
        { match: false, text: "-bar-" },
        { match: true, text: "FOO" },
    ]);
    assert.deepEqual(splitHighlightSegments("foofoo.txt", "foo"), [
        { match: true, text: "foofoo" },
        { match: false, text: ".txt" },
    ]);

    // Full query with spaces matches directly before token fallback.
    assert.deepEqual(splitHighlightSegments("my report 2026.pdf", "report 2026"), [
        { match: false, text: "my " },
        { match: true, text: "report 2026" },
        { match: false, text: ".pdf" },
    ]);

    // Multi-token fallback when full phrase does not match.
    assert.deepEqual(splitHighlightSegments("my_report_2026.pdf", "report 2026"), [
        { match: false, text: "my_" },
        { match: true, text: "report" },
        { match: false, text: "_" },
        { match: true, text: "2026" },
        { match: false, text: ".pdf" },
    ]);

    // Overlapping and adjacent multi-token matches merge cleanly.
    assert.deepEqual(splitHighlightSegments("foobar", "foob obar"), [{ match: true, text: "foobar" }]);
    assert.deepEqual(splitHighlightSegments("foobar", "foo bar"), [{ match: true, text: "foobar" }]);

    // XSS payload preserved verbatim without HTML interpretation.
    const xssName = "<img src=x onerror=alert(1)>.png";
    const xssSegments = splitHighlightSegments(xssName, "onerror");
    assert.deepEqual(xssSegments, [
        { match: false, text: "<img src=x " },
        { match: true, text: "onerror" },
        { match: false, text: "=alert(1)>.png" },
    ]);
    assert.equal(xssSegments.map((segment) => segment.text).join(""), xssName);

    // Cap at MAX_HIGHLIGHT_SPANS = 64 while preserving full text concatenation.
    const manyMatches = "a-".repeat(100);
    const cappedSegments = splitHighlightSegments(manyMatches, "a");
    assert.equal(cappedSegments.filter((segment) => segment.match).length, 64);
    assert.equal(cappedSegments.map((segment) => segment.text).join(""), manyMatches);

    // Unicode length-changing case fold preserves exact source text.
    const turkishName = "\u0130stanbul_report.txt";
    const turkishSegments = splitHighlightSegments(turkishName, "report");
    assert.deepEqual(turkishSegments, [
        { match: false, text: "\u0130stanbul_" },
        { match: true, text: "report" },
        { match: false, text: ".txt" },
    ]);
    assert.equal(turkishSegments.map((segment) => segment.text).join(""), turkishName);
    const expandedMatch = splitHighlightSegments("a\u0130", "ai");
    assert.deepEqual(expandedMatch, [{ match: true, text: "a\u0130" }]);
    assert.equal(expandedMatch.map((segment) => segment.text).join(""), "a\u0130");
});

test("computeSelectionByteSummary counts files/folders and ignores invalid or directory sizeBytes", () => {
    assert.deepEqual(computeSelectionByteSummary([]), { fileCount: 0, folderCount: 0, totalBytes: 0 });
    assert.deepEqual(computeSelectionByteSummary(null), { fileCount: 0, folderCount: 0, totalBytes: 0 });

    const summary = computeSelectionByteSummary([
        { isDir: true, name: "docs", sizeBytes: 4096 },
        { isDir: true, name: "empty", sizeBytes: 999999 },
        { isDir: false, name: "a.txt", sizeBytes: 1200 },
        { isDir: false, name: "b.txt", sizeBytes: 800 },
        { isDir: false, name: "nan.txt", sizeBytes: Number.NaN },
        { isDir: false, name: "inf.txt", sizeBytes: Number.POSITIVE_INFINITY },
        { isDir: false, name: "neg.txt", sizeBytes: -50 },
        { isDir: false, name: "str.txt", sizeBytes: "500" },
        { isDir: false, name: "zero.txt", sizeBytes: 0 },
        { isDir: false, name: "undef.txt" },
    ]);
    assert.deepEqual(summary, { fileCount: 8, folderCount: 2, totalBytes: 2000 });
});

test("path validators block mixed-separator UNC, lone surrogates, and enforce Unicode scalar bounds and compare keys", () => {
    // Mixed-separator UNC forms are rejected alongside // and \\\\.
    for (const uncPath of ["/\\server\\share", "\\/server/share", "\\\\server\\share", "//server/share"]) {
        assert.equal(isSafeSystemPath(uncPath), false, `expected UNC path ${JSON.stringify(uncPath)} to be rejected`);
    }

    // Unpaired UTF-16 surrogates are rejected across system, vault, and single-segment validators.
    const loneHigh = "\uD800";
    const loneLow = "\uDC00";
    const reversedPair = "\uDC00\uD800";
    for (const bad of [loneHigh, loneLow, reversedPair]) {
        assert.equal(isSafeSystemPath(`/home/alice/${bad}`), false);
        assert.equal(isSafeVaultRelativePath(`docs/${bad}`), false);
        assert.equal(isSafeSingleSegment(`file_${bad}`), false);
    }
    assert.equal(isSafeSystemPath("/home/alice/\u{1F600}"), true);
    assert.equal(isSafeVaultRelativePath("docs/\u{1F600}.txt"), true);
    assert.equal(isSafeSingleSegment("\u{10400}.txt"), true);

    // isWithinScalarLimit counts Unicode scalars (surrogate pairs = 1) and rejects lone surrogates.
    assert.equal(isWithinScalarLimit("", 0), true);
    assert.equal(isWithinScalarLimit("", 512), true);
    assert.equal(isWithinScalarLimit("a".repeat(512), 512), true);
    assert.equal(isWithinScalarLimit("a".repeat(513), 512), false);
    assert.equal(isWithinScalarLimit("\u{1F600}".repeat(512), 512), true);
    assert.equal(isWithinScalarLimit("\u{1F600}".repeat(513), 512), false);
    assert.equal(isWithinScalarLimit(`ok${loneHigh}`, 512), false);
    assert.equal(isWithinScalarLimit(`ok${loneLow}`, 512), false);
    assert.equal(isWithinScalarLimit(null, 512), false);
    assert.equal(isWithinScalarLimit("abc", -1), false);
    assert.equal(isWithinScalarLimit("abc", Number.NaN), false);

    // normalizePathCompareKey folds Windows drive paths case-insensitively while keeping POSIX/vault case-sensitive.
    assert.equal(normalizePathCompareKey("C:\\Users\\Alice\\", "system"), "c:/users/alice");
    assert.equal(normalizePathCompareKey("c:/users/alice/", "system"), "c:/users/alice");
    assert.equal(normalizePathCompareKey("C:\\", "system"), "c:/");
    assert.equal(normalizePathCompareKey("c:/", "system"), "c:/");
    assert.equal(normalizePathCompareKey("/home/Alice/", "system"), "/home/Alice");
    assert.notEqual(
        normalizePathCompareKey("/home/Alice", "system"),
        normalizePathCompareKey("/home/alice", "system")
    );
    assert.equal(normalizePathCompareKey("docs/Sub/", "vault"), "docs/Sub");
});

test("sortEntries, splitHighlightSegments, Recents root labels, and stripCaseInsensitivePrefix handle Unicode and weak-order edge cases", () => {
    // Shared helpers exported from file_browser_sort.js work directly.
    const readonlySet = sortModule.createReadonlyStringSet(new Set(["a", "b"]));
    assert.equal(Object.isFrozen(readonlySet), true);
    assert.equal(readonlySet.has("a"), true);
    assert.equal(readonlySet.size, 2);
    assert.equal(sortModule.resolveLowercaseExtension({ extension: "..TXT", name: "a.md" }), "txt");
    assert.equal(sortModule.resolveLowercaseExtension({ name: "notes.NOM" }), "nom");

    // Strict weak ordering when entries mix isDir: undefined, false, and true.
    const forwardUndefinedDirs = [
        { isDir: undefined, name: "beta.txt", path: "beta.txt" },
        { isDir: false, name: "alpha.txt", path: "alpha.txt" },
        { isDir: true, name: "folder", path: "folder" },
    ];
    const reverseUndefinedDirs = [...forwardUndefinedDirs].reverse();
    assert.deepEqual(
        sortEntries(forwardUndefinedDirs, { foldersFirst: true, sortBy: "name" }).map((item) => item.name),
        ["folder", "alpha.txt", "beta.txt"]
    );
    assert.deepEqual(
        sortEntries(reverseUndefinedDirs, { foldersFirst: true, sortBy: "name" }).map((item) => item.name),
        ["folder", "alpha.txt", "beta.txt"]
    );

    // Turkish İ + Greek final sigma (ΟΣ -> ος) and astral Deseret (\u{10400} -> \u{10428}) match consistently.
    const greekSource = "\u0130\u039F\u03A3_file.txt";
    assert.equal(
        matchesSearchFilter({ isDir: false, name: greekSource, path: greekSource }, parseSearchQuery("\u039F\u03A3")),
        true
    );
    const greekSegments = splitHighlightSegments(greekSource, "\u039F\u03A3");
    assert.deepEqual(greekSegments, [
        { match: false, text: "\u0130" },
        { match: true, text: "\u039F\u03A3" },
        { match: false, text: "_file.txt" },
    ]);
    assert.equal(greekSegments.map((segment) => segment.text).join(""), greekSource);

    const astralSource = "\u0130\u{10400}_report_\u{1F600}.txt";
    const astralDeseretSegments = splitHighlightSegments(astralSource, "\u{10400}");
    assert.deepEqual(astralDeseretSegments, [
        { match: false, text: "\u0130" },
        { match: true, text: "\u{10400}" },
        { match: false, text: "_report_\u{1F600}.txt" },
    ]);
    assert.equal(astralDeseretSegments.map((segment) => segment.text).join(""), astralSource);

    const emojiSegments = splitHighlightSegments("\u{1F600}notes.txt", "\u{1F600}");
    assert.deepEqual(emojiSegments, [
        { match: true, text: "\u{1F600}" },
        { match: false, text: "notes.txt" },
    ]);

    // Lone-surrogate queries never split astral pairs in source text.
    for (const sourceText of ["\u{1F600}alpha", "\u0130\u{1F600}alpha", "\u{10400}beta"]) {
        for (const loneQuery of ["\uD83D", "\uDE00", "\uD801", "\uDC28", "\uD83D alpha"]) {
            const segments = splitHighlightSegments(sourceText, loneQuery);
            assert.equal(segments.map((segment) => segment.text).join(""), sourceText);
            for (const segment of segments) {
                assert.equal(
                    isWithinScalarLimit(segment.text, segment.text.length),
                    true,
                    `segment ${JSON.stringify(segment.text)} must not contain lone surrogates`
                );
            }
        }
    }

    // Recents display subpath omits redundant separator when homeLabel already ends with / or \.
    const posixRootHomeCaps = { homeLabel: "/", homePath: "/", mode: "system", pathSeparator: "/" };
    assert.equal(computeEntryDisplaySubpath({ path: "/etc/hosts" }, { kind: "recents" }, posixRootHomeCaps), "/etc");
    assert.equal(computeEntryDisplaySubpath({ path: "/swapfile" }, { kind: "recents" }, posixRootHomeCaps), "/");

    const winRootHomeCaps = { homeLabel: "C:\\", homePath: "C:\\", mode: "system", pathSeparator: "\\" };
    assert.equal(
        computeEntryDisplaySubpath({ path: "C:\\Users\\file.txt" }, { kind: "recents" }, winRootHomeCaps),
        "C:\\Users"
    );
    assert.equal(
        computeEntryDisplaySubpath({ path: "C:\\boot.ini" }, { kind: "recents" }, winRootHomeCaps),
        "C:\\"
    );

    // stripCaseInsensitivePrefix does not strip Windows drive roots from POSIX paths starting with /c:/.
    assert.equal(computeSearchRelativePath("/c:/foo/bar", "C:\\foo"), "/c:/foo/bar");
});

test("normalizeConfigOptions enforces scalar bounds, normalized deduplication, and getExplorerViewState validates viewMode", () => {
    const exact512EmojiSystemPath = `/${"\u{1F600}".repeat(511)}`;
    const over512EmojiSystemPath = `/${"\u{1F600}".repeat(512)}`;
    assert.equal(exact512EmojiSystemPath.length, 1023);

    const normalized = normalizeConfigOptions({
        hidden_places: [
            "/home/a/",
            "/home/a",
            "/home/A",
            exact512EmojiSystemPath,
            over512EmojiSystemPath,
            "/home/\uD800bad",
        ],
        pinned_paths: [
            "C:\\Users\\Alice",
            "c:/users/alice/",
            "C:\\Users\\Alice\\",
            "~/Work",
            "~/Work/",
            exact512EmojiSystemPath,
            over512EmojiSystemPath,
            "docs/\uDC00bad",
        ],
        restore_session: true,
        session_path: exact512EmojiSystemPath,
    });
    assert.deepEqual(normalized.hiddenPlaces, ["/home/a/", "/home/A", exact512EmojiSystemPath]);
    assert.deepEqual(normalized.pinnedPaths, ["C:\\Users\\Alice", "~/Work", exact512EmojiSystemPath]);
    assert.equal(normalized.sessionPath, exact512EmojiSystemPath);
    assert.equal(normalizeConfigOptions({ session_path: over512EmojiSystemPath }).sessionPath, null);
    assert.equal(normalizeConfigOptions({ session_path: "/home/\uD800bad" }).sessionPath, null);

    // getExplorerViewState rejects invalid or legacy viewMode on the fast path while preserving valid state identity.
    const validState = createExplorerViewState();
    validState.viewMode = "grid";
    const validNav = { state: validState };
    assert.equal(getExplorerViewState(validNav), validState);

    const legacyColumnsNav = {
        state: {
            expandedDirs: new Set(),
            searchOpen: false,
            searchQuery: "",
            viewMode: "columns",
        },
    };
    assert.equal(getExplorerViewState(legacyColumnsNav).viewMode, null);
    assert.equal(normalizeConfigOptions({ view_mode: "columns" }).viewMode, "list");

    const invalidModeNav = {
        state: {
            expandedDirs: new Set(["docs"]),
            searchOpen: true,
            searchQuery: "abc",
            viewMode: "bogus",
        },
    };
    const repaired = getExplorerViewState(invalidModeNav);
    assert.equal(repaired.viewMode, null);
    assert.equal(invalidModeNav.state, repaired);
    assert.equal(repaired.expandedDirs.has("docs"), true);
    assert.equal(repaired.searchQuery, "abc");

    const undefinedModeNav = {
        state: {
            expandedDirs: new Set(),
            searchOpen: false,
            searchQuery: "",
            viewMode: undefined,
        },
    };
    assert.equal(getExplorerViewState(undefinedModeNav).viewMode, null);
});

test("normalizeConfigOptions accepts STRAT-CONFIG 0.8.0 single-string projections for pinned_paths and hidden_places", () => {
    const posixSingle = normalizeConfigOptions({
        hidden_places: "/home/stefan/Pictures",
        pinned_paths: "/home/stefan/Work",
    });
    assert.deepEqual(posixSingle.pinnedPaths, ["/home/stefan/Work"]);
    assert.deepEqual(posixSingle.hiddenPlaces, ["/home/stefan/Pictures"]);

    const windowsSingle = normalizeConfigOptions({
        hidden_places: "C:\\Users\\Stefan\\Music",
        pinned_paths: "D:\\Projects",
    });
    assert.deepEqual(windowsSingle.pinnedPaths, ["D:\\Projects"]);
    assert.deepEqual(windowsSingle.hiddenPlaces, ["C:\\Users\\Stefan\\Music"]);

    const vaultSingle = normalizeConfigOptions({
        hidden_places: "archive",
        pinned_paths: "projects/2026",
    });
    assert.deepEqual(vaultSingle.pinnedPaths, ["projects/2026"]);
    assert.deepEqual(vaultSingle.hiddenPlaces, ["archive"]);

    // Unsafe, empty, oversized, and non-string scalar values must still be rejected cleanly.
    const oversizedPath = `/${"a".repeat(512)}`;
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: "" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: "../escape" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: "/home/stefan/../etc" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: ".stratomicon/config.nom" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: "/home/stefan/\u202Eevil" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: "/home/\uD800bad" }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: oversizedPath }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ pinned_paths: 42 }).pinnedPaths, []);
    assert.deepEqual(normalizeConfigOptions({ hidden_places: true }).hiddenPlaces, []);
    assert.deepEqual(normalizeConfigOptions({ hidden_places: { path: "/home/a" } }).hiddenPlaces, []);
});

test("resolveVaultRelativePathFromSystemPath maps in-vault desktop paths safely and rejects escapes", () => {
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/images/hero.webp", "/home/stefan/Vault"),
        "images/hero.webp"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/hero.webp", "/home/stefan/Vault/"),
        "hero.webp"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("c:\\users\\stefan\\vault\\Media\\Hero.webp", "C:\\Users\\Stefan\\Vault"),
        "Media/Hero.webp"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/VaultOther/hero.webp", "/home/stefan/Vault"),
        null,
        "sibling prefix directory must not match vault root"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault", "/home/stefan/Vault"),
        null,
        "vault root itself is not a vault-relative file"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Pictures/hero.webp", "/home/stefan/Vault"),
        null
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/.stratomicon/config.nom", "/home/stefan/Vault"),
        null,
        ".stratomicon internal directory must never resolve as a vault file"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/.env", "/home/stefan/Vault"),
        null,
        "hidden dotfiles inside vault must return null to match Stratomicon containment rules"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/.git/config", "/home/stefan/Vault"),
        null,
        "hidden dot-prefixed folders inside vault must return null"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("~/Vault/hero.webp", "/home/stefan/Vault"),
        null,
        "unexpanded tilde paths must be rejected"
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/../etc/passwd", "/home/stefan/Vault"),
        null
    );
    assert.equal(resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/a.webp", ""), null);

    // resolveVaultDirRelativePathFromSystemPath also accepts the Vault root itself as "".
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Vault", "/home/stefan/Vault"),
        ""
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Vault/", "/home/stefan/Vault"),
        ""
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("c:\\users\\stefan\\vault", "C:\\Users\\Stefan\\Vault"),
        ""
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Vault/docs/specs", "/home/stefan/Vault"),
        "docs/specs"
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Other", "/home/stefan/Vault"),
        null
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Vault/.stratomicon", "/home/stefan/Vault"),
        null
    );

    // resolveSystemPathFromVaultRelativePath joins safe vault-relative paths onto POSIX and Windows vault roots.
    assert.equal(
        resolveSystemPathFromVaultRelativePath("", "/home/stefan/Vault", "/"),
        "/home/stefan/Vault"
    );
    assert.equal(
        resolveSystemPathFromVaultRelativePath("docs/specs/note.md", "/home/stefan/Vault/", "/"),
        "/home/stefan/Vault/docs/specs/note.md"
    );
    assert.equal(
        resolveSystemPathFromVaultRelativePath("docs/note.md", "C:\\Users\\Stefan\\Vault\\", "\\"),
        "C:\\Users\\Stefan\\Vault\\docs\\note.md"
    );
    assert.equal(resolveSystemPathFromVaultRelativePath("../escape.md", "/home/stefan/Vault", "/"), null);
    assert.equal(resolveSystemPathFromVaultRelativePath(".stratomicon/config.nom", "/home/stefan/Vault", "/"), null);
    assert.equal(resolveSystemPathFromVaultRelativePath("docs/note.md", "~/Vault", "/"), null);
});

test("resolveWindowShellHeaderMeta derives current folder title and disambiguating subtitle across Vault and System-FS", () => {
    const vaultCaps = { homeLabel: "Vault", homePath: "", mode: "vault", pathSeparator: "/" };
    const linuxCaps = { homeLabel: "~", homePath: "/home/stefan", mode: "system", pathSeparator: "/" };
    const winCaps = { homeLabel: "~", homePath: "C:\\Users\\Stefan", mode: "system", pathSeparator: "\\" };
    const posixRootFallbackCaps = { homeLabel: "~", homePath: "/", mode: "system", pathSeparator: "/" };

    // Vault mode: root, single top-level folder, nested folder, and Recents.
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "directory", path: "" }, "Vault"), vaultCaps),
        { subtitle: null, title: "Vault" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "directory", path: "docs" }, "Vault"), vaultCaps),
        { subtitle: null, title: "docs" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "docs/specs/2026" }, "Vault"),
            vaultCaps
        ),
        { subtitle: "docs/specs/2026", title: "2026" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "recents" }, "Vault"), vaultCaps),
        { subtitle: null, title: "Recents" }
    );

    // Desktop Linux mode: Home, custom Home place label, subfolders, root, Recents, Trash.
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "/home/stefan", title: "~" }, "~"),
            linuxCaps
        ),
        { subtitle: "/home/stefan", title: "Home" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "/home/stefan/Pictures" }, "~"),
            { ...linuxCaps, homePath: "/home/stefan/Pictures" },
            [{ icon: "home", id: "home", kind: "home", label: "Pictures", path: "/home/stefan/Pictures" }]
        ),
        { subtitle: "/home/stefan/Pictures", title: "Pictures" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "/home/stefan/Development/stratomicon-files" }, "~"),
            linuxCaps
        ),
        { subtitle: "/home/stefan/Development/stratomicon-files", title: "stratomicon-files" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "directory", path: "/etc" }, "~"), linuxCaps),
        { subtitle: "/etc", title: "etc" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "/" }, "~"),
            posixRootFallbackCaps
        ),
        { subtitle: null, title: "/" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "recents" }, "~"), linuxCaps),
        { subtitle: null, title: "Recents" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "trash" }, "~"), linuxCaps),
        { subtitle: null, title: "Trash" }
    );

    // Desktop Windows mode: Home (case-insensitive match), nested folder, and drive roots.
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "c:\\users\\stefan" }, "~"),
            winCaps
        ),
        { subtitle: "c:\\users\\stefan", title: "Home" }
    );
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "C:\\Users\\Stefan\\Documents" }, "~"),
            winCaps
        ),
        { subtitle: "C:\\Users\\Stefan\\Documents", title: "Documents" }
    );
    for (const driveRoot of ["C:\\", "C:/", "C:"]) {
        assert.deepEqual(
            resolveWindowShellHeaderMeta(createExplorerLocation({ kind: "directory", path: driveRoot }, "~"), winCaps),
            { subtitle: null, title: "C:\\" }
        );
    }

    // Security & length bounds: strips C0/BiDi chars, keeps literal XSS text, preserves full short leaf title on long paths.
    assert.deepEqual(
        resolveWindowShellHeaderMeta(
            createExplorerLocation({ kind: "directory", path: "/home/stefan/\u202e\nEvil\u0000Dir" }, "~"),
            linuxCaps
        ),
        { subtitle: "/home/stefan/EvilDir", title: "EvilDir" }
    );
    const deepPath = `/home/stefan/${"nested-segment/".repeat(10)}stratomicon-files`;
    const deepMeta = resolveWindowShellHeaderMeta(
        createExplorerLocation({ kind: "directory", path: deepPath }, "~"),
        linuxCaps
    );
    assert.equal(deepMeta.title, "stratomicon-files");
    assert.equal(deepMeta.subtitle?.length, 128);
});

test("path security split, surrogate-safe control stripping, vault segment byte limit, copy overflow sanitization, immutable EMPTY_STRING_SET, and dead icon cleanup", () => {
    // Layer-0 path security module exports directly without pass-through barrels.
    assert.equal(pathSecurityModule.MAX_SEGMENT_BYTES, 255);
    assert.equal(typeof pathSecurityModule.exceedsUtf8ByteLimit, "function");
    assert.equal(pathSecurityModule.exceedsUtf8ByteLimit("a".repeat(255), 255), false);
    assert.equal(pathSecurityModule.exceedsUtf8ByteLimit("a".repeat(256), 255), true);
    assert.equal(typeof pathSecurityModule.isSafeSystemPath, "function");
    assert.equal(typeof pathSecurityModule.isSafeVaultRelativePath, "function");
    assert.equal(typeof pathSecurityModule.isSafeSingleSegment, "function");
    assert.equal(typeof pathSecurityModule.isStrictAbsoluteSystemPath, "function");
    assert.equal(typeof pathSecurityModule.isTildeShorthand, "function");
    assert.equal(typeof pathSecurityModule.stripControlCharacters, "function");
    assert.equal(typeof pathSecurityModule.stripTrailingSystemSeparators, "function");
    assert.equal(isStrictAbsoluteSystemPath, pathSecurityModule.isStrictAbsoluteSystemPath);
    assert.equal(isTildeShorthand, pathSecurityModule.isTildeShorthand);
    assert.equal(typeof pathsModule.stripTrailingSeparatorsPreservingRoot, "function");
    assert.equal(typeof pathsModule.stripCaseInsensitivePrefix, "function");
    assert.equal(pathsModule.NATURAL_NAME_COLLATOR instanceof Intl.Collator, true);

    // isTildeShorthand and isStrictAbsoluteSystemPath semantics.
    assert.equal(isTildeShorthand("~"), true);
    assert.equal(isTildeShorthand("~/Work"), true);
    assert.equal(isTildeShorthand("~\\Work"), true);
    assert.equal(isTildeShorthand("~alice"), false);
    assert.equal(isTildeShorthand("/home/alice"), false);
    assert.equal(isTildeShorthand(null), false);

    assert.equal(isStrictAbsoluteSystemPath("/home/alice"), true);
    assert.equal(isStrictAbsoluteSystemPath("/"), true);
    assert.equal(isStrictAbsoluteSystemPath("C:\\Users\\Alice"), true);
    assert.equal(isStrictAbsoluteSystemPath("D:/Projects"), true);
    assert.equal(isStrictAbsoluteSystemPath("~"), false);
    assert.equal(isStrictAbsoluteSystemPath("~/Work"), false);
    assert.equal(isStrictAbsoluteSystemPath("~\\Work"), false);
    assert.equal(isStrictAbsoluteSystemPath("//server/share"), false);
    assert.equal(isStrictAbsoluteSystemPath("relative/path"), false);

    // stripControlCharacters preserves UTF-16 surrogate pairs without emitting lone surrogates at maxLength.
    assert.equal(stripControlCharacters("a\u{1F600}b", 2), "a");
    assert.equal(stripControlCharacters("a\u{1F600}b", 3), "a\u{1F600}");
    assert.equal(stripControlCharacters("\u{1F600}", 1), "");
    assert.equal(stripControlCharacters("\u{1F600}", 2), "\u{1F600}");
    assert.equal(stripControlCharacters("\x00\u{1F600}\u202Eb", 2), "\u{1F600}");
    assert.equal(stripControlCharacters("\u{1F600}\u{1F525}", 3), "\u{1F600}");
    assert.equal(isWithinScalarLimit(stripControlCharacters("a\u{1F600}b", 2), 2), true);

    // areVaultSegmentsSafe enforces 255-byte MAX_SEGMENT_BYTES per segment while allowing 256-byte multi-segment paths.
    assert.equal(isSafeVaultRelativePath("a".repeat(255)), true);
    assert.equal(isSafeVaultRelativePath("a".repeat(256)), false);
    assert.equal(isSafeVaultRelativePath(`${"a".repeat(200)}/${"b".repeat(55)}`), true);
    assert.equal(isSafeVaultRelativePath("\u20AC".repeat(85)), true);
    assert.equal(isSafeVaultRelativePath(`${"\u20AC".repeat(85)}a`), false);

    // buildBoundedCopyCandidate overflow branch strips trailing dots/spaces and bare "." to guarantee isSafeSingleSegment.
    const encoder = new TextEncoder();
    const trailingSpaceOverflow = buildUniqueCopyName(`a.${"e".repeat(249)} x`, []);
    assert.equal(trailingSpaceOverflow, `copy.${"e".repeat(249)}`);
    assert.equal(encoder.encode(trailingSpaceOverflow).length <= 255, true);
    assert.equal(isSafeSingleSegment(trailingSpaceOverflow), true);
    assert.equal(trailingSpaceOverflow.endsWith(" "), false);

    const allSpacesOverflow = buildUniqueCopyName(`a.${" ".repeat(251)}x`, []);
    assert.equal(allSpacesOverflow, "copy");
    assert.equal(isSafeSingleSegment(allSpacesOverflow), true);

    const allSpacesOverflowSecond = buildUniqueCopyName(`a.${" ".repeat(251)}x`, ["copy"]);
    assert.equal(allSpacesOverflowSecond, "copy 2");
    assert.equal(isSafeSingleSegment(allSpacesOverflowSecond), true);

    // EMPTY_STRING_SET is a genuinely immutable Set instance.
    assert.equal(EMPTY_STRING_SET instanceof Set, true);
    assert.equal(Object.isFrozen(EMPTY_STRING_SET), true);
    assert.equal(EMPTY_STRING_SET.size, 0);
    assert.equal(EMPTY_STRING_SET.has("a"), false);
    assert.deepEqual([...EMPTY_STRING_SET], []);
    assert.throws(
        () => /** @type {Set<string>} */ (EMPTY_STRING_SET).add("a"),
        { message: "EMPTY_STRING_SET is immutable.", name: "TypeError" }
    );
    assert.throws(
        () => /** @type {Set<string>} */ (EMPTY_STRING_SET).delete("a"),
        { message: "EMPTY_STRING_SET is immutable.", name: "TypeError" }
    );
    assert.throws(
        () => /** @type {Set<string>} */ (EMPTY_STRING_SET).clear(),
        { message: "EMPTY_STRING_SET is immutable.", name: "TypeError" }
    );
    assert.equal(EMPTY_STRING_SET.size, 0);
    assert.equal(EMPTY_STRING_SET.has("a"), false);

    // Dead "split" and "split-vertical" icons are removed from UI_ICON_SHAPES and fall back to "file".
    const doc = new MockDocument();
    const uiDom = STRATOMICON_UI.dom;
    const splitIcon = createUiIcon(doc, uiDom, "split");
    const splitVerticalIcon = createUiIcon(doc, uiDom, "split-vertical");
    assert.equal(splitIcon.querySelectorAll("rect").length, 0);
    assert.equal(splitIcon.querySelectorAll("path").length, 1);
    assert.equal(splitVerticalIcon.querySelectorAll("rect").length, 0);
    assert.equal(splitVerticalIcon.querySelectorAll("path").length, 1);
});

test("normalizeFileUriToLocalPath and normalizeLocalPathLinkTarget decode safe local links and reject unsafe targets", () => {
    assert.equal(
        typeof pathSecurityModule.normalizeFileUriToLocalPath,
        "function",
        "path security must export normalizeFileUriToLocalPath"
    );
    assert.equal(
        typeof pathSecurityModule.normalizeLocalPathLinkTarget,
        "function",
        "path security module must export normalizeLocalPathLinkTarget"
    );

    // Valid file:/// URIs (POSIX, Windows drive, case-insensitive scheme, percent-encoded spaces, ?/#, and UTF-8).
    assert.equal(normalizeFileUriToLocalPath("file:///home/stefan/My%20Docs"), "/home/stefan/My Docs");
    assert.equal(normalizeFileUriToLocalPath("FILE:///home/stefan"), "/home/stefan");
    assert.equal(normalizeFileUriToLocalPath("File:///C:/Users/Stefan"), "C:/Users/Stefan");
    assert.equal(
        normalizeFileUriToLocalPath("file:///home/stefan/notes%3Fv1%23top.txt"),
        "/home/stefan/notes?v1#top.txt"
    );
    assert.equal(
        normalizeFileUriToLocalPath("file:///home/stefan/caf%C3%A9/notes.txt"),
        "/home/stefan/caf\u00E9/notes.txt"
    );
    assert.equal(
        normalizeFileUriToLocalPath("file:///C:/Users/Stefan/My%20Docs"),
        "C:/Users/Stefan/My Docs"
    );
    assert.equal(normalizeFileUriToLocalPath("file:///C:/"), "C:/");
    assert.equal(normalizeFileUriToLocalPath("file:///"), "/");

    // Invalid file:// URIs must fail closed (including unencoded RFC 8089 ? and #).
    const invalidFileUris = [
        "",
        "file://evil.example/share/doc",
        "file://localhost/home/stefan",
        "file:////server/share",
        "file:///%5C%5Cserver%5Cshare",
        "file:///\\server\\share",
        "file:///C:",
        "file:///home/has space",
        "file:///home/trailing%20",
        " file:///home/stefan",
        "file:///home/%2e%2e/etc",
        "file:///home/./etc",
        "file:///home/null%00byte",
        "file:///home/bad%2",
        "file:///home/bad%ZZ",
        "file:///home/bad%FF",
        "file:///home/bidi%E2%80%AEevil",
        "file:///C:/ads:stream",
        "file:///home/stefan/notes.txt?query=1",
        "file:///home/stefan/notes.txt#frag",
        "FILE:///home/stefan/notes.txt?a=1#b",
        "/home/stefan",
    ];
    for (const candidate of invalidFileUris) {
        assert.equal(
            normalizeFileUriToLocalPath(candidate),
            null,
            `expected file URI ${JSON.stringify(candidate)} to be rejected`
        );
    }

    // Valid local_path link targets (absolute POSIX, Windows, home shorthand, file:/// URI).
    assert.equal(normalizeLocalPathLinkTarget("/home/stefan/docs/"), "/home/stefan/docs");
    assert.equal(normalizeLocalPathLinkTarget("/"), "/");
    assert.equal(normalizeLocalPathLinkTarget("~"), "~");
    assert.equal(normalizeLocalPathLinkTarget("~/docs/readme.txt"), "~/docs/readme.txt");
    assert.equal(normalizeLocalPathLinkTarget("~\\docs\\readme.txt"), "~\\docs\\readme.txt");
    assert.equal(normalizeLocalPathLinkTarget("C:/Users/Stefan/Docs/"), "C:/Users/Stefan/Docs");
    assert.equal(normalizeLocalPathLinkTarget("C:\\Users\\Stefan\\Docs\\"), "C:\\Users\\Stefan\\Docs");
    assert.equal(normalizeLocalPathLinkTarget("C:\\"), "C:\\");
    assert.equal(
        normalizeLocalPathLinkTarget("  file:///home/stefan/My%20Docs/  "),
        "/home/stefan/My Docs"
    );

    // Invalid local_path link targets must fail closed.
    const invalidTargets = [
        null,
        undefined,
        "",
        "   ",
        "relative/path.txt",
        "https://example.com/path",
        "javascript:alert(1)",
        "file://evil.example/share",
        "//server/share/file.txt",
        "\\\\server\\share\\file.txt",
        "/home/stefan/../etc/passwd",
        "/home/stefan/./notes",
        "C:\\Users\\..\\Windows",
        "C:/Users/Stefan/file.txt:ads",
        "~//etc/passwd",
        "~\\\\server\\share",
        "~/C:/Windows",
        "~\\D:\\Secret",
        "/home/stefan/\0null",
        "/home/stefan/\nnewline",
        "/home/stefan/\u202Ebidi",
        "/home/\uD800lone",
        `/${"a".repeat(4097)}`,
    ];
    for (const candidate of invalidTargets) {
        assert.equal(
            normalizeLocalPathLinkTarget(candidate),
            null,
            `expected local_path target ${JSON.stringify(candidate)} to be rejected`
        );
    }
});

test("measureUtf8ByteLength, boundOpenSiblingPaths, and buildOpenFileOptions enforce UTF-8, count, and control bounds", () => {
    // 1. measureUtf8ByteLength matches TextEncoder across ASCII, multi-byte UTF-8, surrogate pairs, and non-strings.
    const encoder = new TextEncoder();
    for (const sample of ["", "abc", "caf\u00E9", "\u20AC\u6F22", "\u{1F600}\u{10400}x"]) {
        assert.equal(
            measureUtf8ByteLength(sample),
            encoder.encode(sample).length,
            `UTF-8 byte length must match TextEncoder for ${JSON.stringify(sample)}`
        );
    }
    assert.equal(measureUtf8ByteLength(null), 0);
    assert.equal(measureUtf8ByteLength(undefined), 0);

    // 2. boundOpenSiblingPaths handles null options, invalid indices, tight UTF-8 caps, and oversized single paths.
    assert.equal(boundOpenSiblingPaths(null, 0), null);
    assert.equal(boundOpenSiblingPaths(["a.png"], -1), null);
    assert.equal(boundOpenSiblingPaths(["a.png"], 1), null);
    assert.deepEqual(boundOpenSiblingPaths(["a.png", "b.png", "c.png"], 1, null), ["a.png", "b.png", "c.png"]);
    assert.deepEqual(boundOpenSiblingPaths(["a.png", "b.png", "c.png", "d.png"], 2, { maxCount: 2 }), ["b.png", "c.png"]);
    assert.equal(boundOpenSiblingPaths(["long-path.png"], 0, { maxUtf8Bytes: 4 }), null);
    assert.deepEqual(
        boundOpenSiblingPaths(["a.png", "b.png", "c.png", "d.png"], 1, { maxUtf8Bytes: 17 }),
        ["a.png", "b.png"]
    );
    assert.deepEqual(
        boundOpenSiblingPaths(["a.png", "b.png", "c.png", "d.png"], 1, { maxUtf8Bytes: 16 }),
        ["b.png"]
    );

    // Windows backslash-heavy and quote-bearing paths never exceed maxUtf8Bytes when JSON-serialized.
    const windowsPaths = [
        'C:\\Users\\Stefan\\Pics\\a"1.png',
        "C:\\Users\\Stefan\\Pics\\b\\c\\d.png",
        "C:\\Users\\Stefan\\Pics\\e\\f\\g.png",
        "C:\\Users\\Stefan\\Pics\\h\\i\\j.png",
    ];
    for (const budget of [40, 80, 120, 160]) {
        const bounded = boundOpenSiblingPaths(windowsPaths, 1, { maxUtf8Bytes: budget });
        if (bounded !== null) {
            const actualBytes = encoder.encode(JSON.stringify(bounded)).length;
            assert.equal(
                actualBytes <= budget,
                true,
                `serialized sibling bytes (${actualBytes}) must not exceed budget (${budget})`
            );
        }
    }

    // 3. buildOpenFileOptions strips control/BiDi characters from mimeType, bounds MIME length, and omits empty options.
    assert.equal(buildOpenFileOptions("", null), undefined);
    assert.equal(buildOpenFileOptions("  \x00\u202E  ", []), undefined);
    assert.deepEqual(buildOpenFileOptions("image/\x00png\u202E", ["a.png"]), {
        mimeType: "image/png",
        siblings: ["a.png"],
    });
    const longMime = buildOpenFileOptions(`image/${"x".repeat(200)}`, null);
    assert.equal(longMime.mimeType.length, 128);
});

test("loadNormalizedConfigOptions and persistConfigOption use context.settings device bucket and log diagnostics", async () => {
    const calls = [];
    const warnings = [];
    const lifecycle = new AbortController();
    const state = { config: normalizeConfigOptions({}), configEpoch: 0 };

    // 1. Reads via getAll({ view: "device" }) first and falls back to get(null, { view: "device" }) when getAll is absent.
    await loadNormalizedConfigOptions(
        {
            async getAll(readOptions) {
                calls.push(["getAll", readOptions]);
                return { folders_first: false, show_hidden: true, sort_by: "size", sort_direction: "desc" };
            },
        },
        state,
        lifecycle.signal,
        (eventName, error) => warnings.push({ error, eventName })
    );
    assert.equal(state.config.showHidden, true);
    assert.equal(state.config.foldersFirst, false);
    assert.equal(state.config.sortBy, "size");

    await loadNormalizedConfigOptions(
        {
            async get(key, readOptions) {
                calls.push(["get", key, readOptions]);
                return { view_mode: "grid" };
            },
        },
        state,
        lifecycle.signal,
        (eventName, error) => warnings.push({ error, eventName })
    );
    assert.equal(state.config.viewMode, "grid");

    // 2. Persists values via settings.set and clears null/empty arrays via settings.remove in device bucket.
    const settingsClient = {
        async remove(key, options) {
            calls.push(["remove", key, options]);
        },
        async set(key, value, options) {
            calls.push(["set", key, value, options]);
        },
    };
    await persistConfigOption(settingsClient, "show_hidden", true, (eventName, error) =>
        warnings.push({ error, eventName })
    );
    await persistConfigOption(settingsClient, "pinned_paths", [], (eventName, error) =>
        warnings.push({ error, eventName })
    );
    await persistConfigOption(settingsClient, "session_path", null, (eventName, error) =>
        warnings.push({ error, eventName })
    );
    assert.deepEqual(calls, [
        ["getAll", { view: "device" }],
        ["get", null, { view: "device" }],
        ["set", "show_hidden", true, { bucket: "device" }],
        ["remove", "pinned_paths", { bucket: "device" }],
        ["remove", "session_path", { bucket: "device" }],
    ]);

    // 3. Read/write errors emit settings diagnostic event names without throwing.
    await loadNormalizedConfigOptions(
        {
            async getAll() {
                throw new Error("read boom");
            },
        },
        state,
        lifecycle.signal,
        (eventName, error) => warnings.push({ error: error.message, eventName })
    );
    await persistConfigOption(
        {
            async set() {
                throw new Error("write boom");
            },
        },
        "sort_by",
        "name",
        (eventName, error) => warnings.push({ error: error.message, eventName })
    );
    assert.deepEqual(warnings, [
        { error: "read boom", eventName: "files.settings_read_failed" },
        { error: "write boom", eventName: "files.settings_write_failed" },
    ]);
});

test("POSIX vault resolution rejects backslashes and domain helpers enforce strict thumbnail, transfer, and file-handling security", async () => {
    // 1. POSIX vault mapping rejects backslashes so literal POSIX filenames cannot alias subfolders.
    assert.equal(
        resolveVaultRelativePathFromSystemPath("/home/stefan/Vault/docs\\secret.nom", "/home/stefan/Vault"),
        null
    );
    assert.equal(
        resolveVaultDirRelativePathFromSystemPath("/home/stefan/Vault/docs\\sub", "/home/stefan/Vault"),
        null
    );
    assert.equal(
        resolveVaultRelativePathFromSystemPath("C:\\Users\\Stefan\\Vault\\docs\\ok.nom", "C:\\Users\\Stefan\\Vault"),
        "docs/ok.nom"
    );

    // 2. Thumbnail target validation rejects unexpanded tilde shorthands; blob URL validation enforces safe inner origins.
    assert.equal(resolveThumbnailTarget({ path: "~" }, "system"), null);
    assert.equal(resolveThumbnailTarget({ path: "~/photo.png" }, "system"), null);
    assert.equal(resolveThumbnailTarget({ path: "~\\photo.png" }, "system"), null);
    assert.equal(
        resolveValidatedTargetFromRequest({ target: { kind: "system", path: "~/photo.png" } }),
        null
    );
    assert.deepEqual(
        resolveValidatedTargetFromRequest({ target: { kind: "system", path: "/home/stefan/photo.png" } }),
        { kind: "system", path: "/home/stefan/photo.png" }
    );
    assert.equal(extractThumbnailErrorCode({ code: "thumbnail_timeout" }), "thumbnail_timeout");
    assert.equal(extractThumbnailPolicyErrorCode({ code: "thumbnail_timeout" }), "thumbnail_timeout");

    const allowedBlobUrls = [
        "blob:null/1234-5678",
        "blob:nodedata:0fdb7bd4-ca89-4c3b-a5bf-88961b3c2ff9",
        "blob:stratomicon-plugin://localhost/thumb-1",
        "blob:http://127.0.0.1:3847/thumb-1",
        "blob:http://localhost:5173/thumb-1",
        "blob:https://localhost/thumb-1",
        "blob:http://[::1]:8080/thumb-1",
        "blob:https://stratomicon-plugin.localhost/thumb-1",
    ];
    for (const candidate of allowedBlobUrls) {
        assert.equal(isSafeThumbnailUrl(candidate), true, `expected blob URL allowed: ${candidate}`);
    }
    const rejectedBlobUrls = [
        "blob:",
        "blob:null/",
        "blob:null/has space",
        "blob:null/has\ttab",
        "blob:https://evil.com/x",
        "blob:javascript:alert(1)",
        "blob:file:///etc/passwd",
        "blob:data:image/png;base64,iVBOR",
        "blob:http://user:pass@127.0.0.1/thumb-1",
        "blob:http://127.0.0.1/has space",
        "blob:http://127.0.0.1/",
        "blob:thumb-1",
    ];
    for (const candidate of rejectedBlobUrls) {
        assert.equal(isSafeThumbnailUrl(candidate), false, `expected blob URL rejected: ${candidate}`);
    }

    // 3. hydrateTransferCandidates drops trashed stat hits when rejectTrashed is true instead of falling back to stub.
    const abortController = new AbortController();
    const trashedAdapter = {
        async statPath(candidatePath) {
            if (candidatePath === "/home/stefan/trashed.txt") {
                return {
                    isDir: false,
                    name: "trashed.txt",
                    path: candidatePath,
                    trashId: "trash-42",
                };
            }
            if (candidatePath === "/home/stefan/missing.txt") {
                return null;
            }
            return {
                isDir: false,
                name: "ok.txt",
                path: candidatePath,
                trashId: null,
            };
        },
    };
    const candidates = [
        { entityId: null, isDir: false, name: "trashed.txt", path: "/home/stefan/trashed.txt" },
        { entityId: null, isDir: false, name: "missing.txt", path: "/home/stefan/missing.txt" },
        { entityId: null, isDir: false, name: "ok.txt", path: "/home/stefan/ok.txt" },
    ];
    const hydratedRejectTrashed = await hydrateTransferCandidates(
        trashedAdapter,
        candidates,
        abortController.signal
    );
    assert.deepEqual(
        hydratedRejectTrashed.map((entry) => entry.path),
        ["/home/stefan/missing.txt", "/home/stefan/ok.txt"],
        "trashed stat hit must be dropped rather than stubbed, while null stat falls back to stub"
    );
    const hydratedAllowTrashed = await hydrateTransferCandidates(
        trashedAdapter,
        candidates,
        abortController.signal,
        { rejectTrashed: false }
    );
    assert.deepEqual(
        hydratedAllowTrashed.map((entry) => entry.path),
        ["/home/stefan/trashed.txt", "/home/stefan/missing.txt", "/home/stefan/ok.txt"]
    );

    // 4. usesStratomiconFileHandling respects explicit canOpenSystemFile === false even when shell.openSystemFile exists.
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.activeVaultPath = "/home/stefan/Vault";
    state.capabilities = {
        ...state.capabilities,
        canOpenSystemFile: false,
        canOpenVaultFile: true,
        mode: "system",
    };
    const shellWithOpenSystemFile = {
        openSystemFile: async () => true,
        openVaultFile: async () => true,
    };
    const outsideEntry = { isDir: false, isSymlink: false, name: "pic.png", path: "/home/stefan/Pictures/pic.png", trashId: null };
    const insideEntry = { isDir: false, isSymlink: false, name: "doc.md", path: "/home/stefan/Vault/doc.md", trashId: null };
    assert.equal(usesStratomiconFileHandling(outsideEntry, state, shellWithOpenSystemFile), false);
    assert.equal(usesStratomiconFileHandling(insideEntry, state, shellWithOpenSystemFile), true);
    state.capabilities.canOpenSystemFile = true;
    assert.equal(usesStratomiconFileHandling(outsideEntry, state, shellWithOpenSystemFile), true);
    delete state.capabilities.canOpenSystemFile;
    assert.equal(usesStratomiconFileHandling(outsideEntry, state, shellWithOpenSystemFile), true);
});

test("deduplicated helpers, parsed highlight queries, ASCII natural sort parity, and zero-alloc fast paths work accurately", () => {
    // 1. resolvePathMode and classifyExtensionCategory direct exports.
    assert.equal(resolvePathMode("/home/stefan"), "system");
    assert.equal(resolvePathMode("/"), "system");
    assert.equal(resolvePathMode("C:\\Users\\Stefan"), "system");
    assert.equal(resolvePathMode("D:/Work"), "system");
    assert.equal(resolvePathMode("~"), "system");
    assert.equal(resolvePathMode("~/Docs"), "system");
    assert.equal(resolvePathMode("~\\Docs"), "system");
    assert.equal(resolvePathMode("docs/specs"), "vault");
    assert.equal(resolvePathMode(""), "vault");
    assert.equal(resolvePathMode(null), "vault");

    assert.equal(classifyExtensionCategory("nom"), "nom");
    assert.equal(classifyExtensionCategory("pdf"), "pdf");
    assert.equal(classifyExtensionCategory("png"), "image");
    assert.equal(classifyExtensionCategory("zip"), "archive");
    assert.equal(classifyExtensionCategory("mp3"), "audio");
    assert.equal(classifyExtensionCategory("mp4"), "video");
    assert.equal(classifyExtensionCategory("js"), "code");
    assert.equal(classifyExtensionCategory("md"), "document");
    assert.equal(classifyExtensionCategory("bin"), "generic");

    // 2. stripControlCharacters clean fast path returns identical reference without copying.
    const cleanText = "clean-filename_2026.nom";
    assert.equal(stripControlCharacters(cleanText) === cleanText, true);
    assert.equal(stripControlCharacters(cleanText, cleanText.length) === cleanText, true);

    // 3. splitHighlightSegments accepts pre-parsed ParsedSearchQuery objects and caches raw string queries.
    const parsedQuery = parseSearchQuery("report ext:pdf,md");
    assert.equal(parsedQuery.extensionSet instanceof Set, true);
    assert.equal(parsedQuery.extensionSet.has("pdf"), true);
    assert.equal(parsedQuery.extensionSet.has("md"), true);
    assert.equal(parsedQuery.extensionSet.has("txt"), false);
    assert.deepEqual(splitHighlightSegments("Annual_Report.pdf", parsedQuery), [
        { match: false, text: "Annual_" },
        { match: true, text: "Report" },
        { match: false, text: ".pdf" },
    ]);
    assert.deepEqual(splitHighlightSegments("Report_Final.pdf", "report ext:pdf"), [
        { match: true, text: "Report" },
        { match: false, text: "_Final.pdf" },
    ]);
    assert.deepEqual(splitHighlightSegments("Second_Report.pdf", "report ext:pdf"), [
        { match: false, text: "Second_" },
        { match: true, text: "Report" },
        { match: false, text: ".pdf" },
    ]);
    // Synthetic ParsedSearchQuery without extensionSet still works in matchesSearchFilter.
    assert.equal(
        matchesSearchFilter(
            { extension: "png", isDir: false, name: "a.png", path: "a.png" },
            { extensions: ["png"], nameQuery: "", raw: "ext:png" }
        ),
        true
    );

    // 4. Exhaustive ASCII + edge-case equivalence check between sortEntries and NATURAL_NAME_COLLATOR.
    const printableAscii = [];
    for (let code = 0x20; code <= 0x7e; code += 1) {
        printableAscii.push(String.fromCharCode(code));
    }
    let seed = 987654321;
    const nextRand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed;
    };
    const generatedEntries = [];
    for (let index = 0; index < 300; index += 1) {
        const length = 1 + (nextRand() % 10);
        let name = "";
        for (let pos = 0; pos < length; pos += 1) {
            const bucket = nextRand() % 10;
            if (bucket < 4) {
                name += String.fromCharCode(0x30 + (nextRand() % 10));
            } else if (bucket < 7) {
                name += String.fromCharCode((nextRand() % 2 === 0 ? 0x41 : 0x61) + (nextRand() % 26));
            } else {
                name += printableAscii[nextRand() % printableAscii.length];
            }
        }
        generatedEntries.push({ isDir: false, name, path: `p/${index}/${name}` });
    }
    // Add tricky boundary names: leading zeros, 260-digit numbers, Arabic-Indic digits, combining accents.
    const boundaryNames = [
        "0",
        "00",
        "01",
        "1",
        "002",
        "2",
        "10",
        "1\u0660",
        "a",
        "A",
        "a\u0301",
        "a_1",
        "a-1",
        "a 1",
        "IMG_02.png",
        "img_2.png",
        `n_${"1"}${"0".repeat(255)}`,
        `n_${"9"}${"0".repeat(254)}`,
    ];
    for (let index = 0; index < boundaryNames.length; index += 1) {
        generatedEntries.push({ isDir: false, name: boundaryNames[index], path: `b/${index}` });
    }
    const actualSorted = sortEntries(generatedEntries, { foldersFirst: false, sortBy: "name" });
    const referenceSorted = [...generatedEntries].sort((left, right) => {
        const leftLower = left.name.toLowerCase();
        const rightLower = right.name.toLowerCase();
        const collated = NATURAL_NAME_COLLATOR.compare(leftLower, rightLower);
        if (collated !== 0) {
            return collated;
        }
        if (leftLower !== rightLower) {
            return leftLower < rightLower ? -1 : 1;
        }
        return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
    });
    assert.deepEqual(
        actualSorted.map((item) => item.path),
        referenceSorted.map((item) => item.path),
        "sortEntries ASCII fast path and non-ASCII fallback must match NATURAL_NAME_COLLATOR exactly"
    );

    // 5. Same-day timestamp cache across midnight boundary.
    const dayStart = new Date(2026, 5, 15, 0, 0, 0, 0).getTime();
    const sameDayMorning = new Date(2026, 5, 15, 9, 5, 0, 0).getTime();
    const sameDayEvening = new Date(2026, 5, 15, 21, 30, 0, 0).getTime();
    const prevDayLate = new Date(2026, 5, 14, 23, 59, 59, 0).getTime();
    const nextDayEarly = new Date(2026, 5, 16, 0, 0, 1, 0).getTime();
    assert.equal(formatEntryTimestamp(sameDayMorning, sameDayEvening), "9:05 AM");
    assert.equal(formatEntryTimestamp(dayStart, sameDayEvening), "12:00 AM");
    assert.equal(formatEntryTimestamp(prevDayLate, sameDayEvening), "6/14/26");
    assert.equal(formatEntryTimestamp(nextDayEarly, sameDayEvening), "6/16/26");
    assert.equal(formatEntryTimestamp(nextDayEarly, nextDayEarly + 1000), "12:00 AM");

    // 6. Zero-alloc path validators preserve exhaustive boundary rejections (32/33 segments, Unicode whitespace, %2F/%5C, devices).
    const maxSegmentsPath = Array.from({ length: 32 }, (_, index) => `s${index}`).join("/");
    const tooManySegmentsPath = Array.from({ length: 33 }, (_, index) => `s${index}`).join("/");
    assert.equal(isSafeVaultRelativePath(maxSegmentsPath), true);
    assert.equal(isSafeVaultRelativePath(tooManySegmentsPath), false);
    assert.equal(isSafeVaultRelativePath("docs/file /sub"), false);
    assert.equal(isSafeVaultRelativePath("docs/\u00A0name"), true);
    assert.equal(isSafeVaultRelativePath("docs/name\u00A0"), false);
    assert.equal(isSafeVaultRelativePath("\u3000docs"), false);
    assert.equal(isSafeVaultRelativePath("docs%5Cescape"), false);
    assert.equal(isSafeVaultRelativePath("docs%5cescape"), false);
    assert.equal(isSafeVaultRelativePath("docs/ .stratomicon/x"), false);
    assert.equal(isSafeVaultRelativePath("docs/ CON.txt"), false);
    assert.equal(isSafeSingleSegment("good%20name.txt"), true);
    assert.equal(isSafeSingleSegment("bad%2Fname.txt"), false);
    assert.equal(isSafeSingleSegment("bad%5cname.txt"), false);
    assert.equal(isSafeSingleSegment("bad:name.txt"), false);
    assert.equal(isSafeSingleSegment("bad\\name.txt"), false);
    assert.equal(isSafeSingleSegment("PRN.log"), false);
    assert.equal(isSafeSingleSegment("AUX"), false);
    assert.equal(isSafeSingleSegment("COM9.txt"), false);
    assert.equal(isSafeSingleSegment("LPT9.txt"), false);
    assert.equal(isSafeSingleSegment("COM0.txt"), true);
    assert.equal(isSafeSystemPath("/home/stefan/\u3000/etc"), false);
    assert.equal(isSafeSystemPath("/home/stefan/..a"), true);
    assert.equal(isSafeSystemPath("/home/stefan/.a"), true);
    assert.equal(isSafeSystemPath("/home/stefan/a.."), true);

    // 7. Single-pass isSameOrDescendantPath handles roots, siblings, case folding, and empty paths accurately.
    assert.equal(isSameOrDescendantPath("/", "/home/stefan", "system"), true);
    assert.equal(isSameOrDescendantPath("/", "/", "system"), true);
    assert.equal(isSameOrDescendantPath("/", "C:\\Users", "system"), false);
    assert.equal(isSameOrDescendantPath("C:\\", "c:/users/stefan", "system"), true);
    assert.equal(isSameOrDescendantPath("C:\\", "D:\\Users", "system"), false);
    assert.equal(isSameOrDescendantPath("C:\\Users\\Stefan", "c:/users/stefan/Docs", "system"), true);
    assert.equal(isSameOrDescendantPath("C:\\Users\\Stefan", "c:/users/stefan2", "system"), false);
    assert.equal(isSameOrDescendantPath("", "", "vault"), true);
    assert.equal(isSameOrDescendantPath("docs", "", "vault"), false);
    assert.equal(isSameOrDescendantPath("", "/home", "system"), false);
    assert.equal(isSameOrDescendantPath("/home", "", "system"), false);
});
