// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    classifyFileCategory,
    cloneExplorerTabState,
    createExplorerLocation,
    createExplorerTabState,
    expandHomeShorthand,
    extractBasename,
    extractLocationTitle,
    extractLowercaseExtension,
    formatDetailedTimestamp,
    formatEntryTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
    formatPluginError,
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    getTabFocusPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    isSafeVaultRelativePath,
    isSameOrDescendantPath,
    joinDirectoryPath,
    matchesSearchFilter,
    normalizeConfigOptions,
    normalizePathForCompare,
    parseSearchQuery,
    resolveImmediateChildPath,
    setTabFocusPath,
    sortEntries,
    stripControlCharacters,
    VALID_SORT_FIELDS,
    VALID_VIEW_MODES,
} from "../ui/file_browser_model.js";
import {
    createInitialExplorerState,
    findVisibleEntry,
    getSelectedEntries,
    getVisibleRowIds,
    indexVisibleRows,
} from "../ui/file_browser_state.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "../ui/file_icons.js";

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
        '{"__proto__":{"polluted":true},"sort_by":"newest","folders_first":false,"view_mode":"grid","show_hidden":true,"start_split":true,"pinned_paths":["docs","../bad"],"hidden_places":["Trash"]}'
    );
    const normalized = normalizeConfigOptions(malicious);
    assert.equal(normalized.sortBy, "newest");
    assert.equal(normalized.foldersFirst, false);
    assert.equal(normalized.viewMode, "grid");
    assert.equal(normalized.showHidden, true);
    assert.equal(normalized.startSplit, true);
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
    assert.deepEqual([...VALID_VIEW_MODES], ["list", "grid", "columns"]);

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

test("STRAT-UIKIT location, tab-state, and history-focus helpers normalize and isolate explorer state", () => {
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

    const initialState = createExplorerTabState();
    initialState.expandedDirs.add("/home/stefan/docs");
    initialState.searchOpen = true;
    initialState.searchQuery = "ext:md";
    initialState.viewMode = "grid";

    const clonedState = cloneExplorerTabState(initialState);
    assert.notEqual(clonedState.expandedDirs, initialState.expandedDirs);
    assert.equal(clonedState.expandedDirs.has("/home/stefan/docs"), true);
    assert.equal(clonedState.searchOpen, true);
    assert.equal(clonedState.searchQuery, "ext:md");
    assert.equal(clonedState.viewMode, "grid");
    assert.equal(cloneExplorerTabState({ viewMode: "invalid" }).viewMode, null);

    const workspace = STRATOMICON_UI.splitWorkspace.createSplitWorkspace(dirLoc, {
        cloneTabState: (tabState) => cloneExplorerTabState(tabState),
        createTabState: () => createExplorerTabState(),
        tabIdPrefix: "sf-tab",
    });
    const tab = STRATOMICON_UI.splitWorkspace.getActiveTab(workspace, "left");
    assert.ok(tab);
    assert.equal(getExplorerTabState(tab).expandedDirs instanceof Set, true);
    assert.equal(getTabFocusPath(STRATOMICON_UI.splitWorkspace, workspace, "left"), null);

    setTabFocusPath(STRATOMICON_UI.splitWorkspace, workspace, "left", "/home/stefan/docs/a.md");
    assert.equal(getTabFocusPath(STRATOMICON_UI.splitWorkspace, workspace, "left"), "/home/stefan/docs/a.md");
    setTabFocusPath(STRATOMICON_UI.splitWorkspace, workspace, "left", "");
    assert.equal(getTabFocusPath(STRATOMICON_UI.splitWorkspace, workspace, "left"), null);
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
    const paneState = state.panes.left;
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
    assert.deepEqual(getSelectedEntries(state, "left"), []);
    paneState.selection.selectedIds = new Set(["/dir/sub"]);
    assert.deepEqual(getSelectedEntries(state, "left"), [entryB]);

    // Multi-selection preserves visible row order.
    paneState.selection.selectedIds = new Set(["/dir/sub", "/dir/a.txt"]);
    assert.deepEqual(getSelectedEntries(state, "left"), [entryA, entryB]);

    // Direct replacement of visibleRows (as in synthetic test mocks) falls back safely without stale cache hits.
    const entryC = { isDir: false, name: "c.txt", path: "/dir/c.txt" };
    paneState.visibleRows = [{ depth: 0, entry: entryC, expanded: false }];
    assert.deepEqual(getVisibleRowIds(paneState), ["/dir/c.txt"]);
    assert.equal(findVisibleEntry(paneState, "/dir/c.txt"), entryC);
    assert.equal(findVisibleEntry(paneState, "/dir/a.txt"), null);
    paneState.selection.selectedIds = new Set(["/dir/c.txt"]);
    assert.deepEqual(getSelectedEntries(state, "left"), [entryC]);
});
