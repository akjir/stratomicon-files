// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import {
    buildBreadcrumbSegments,
    buildUniqueCopyName,
    classifyFileCategory,
    expandHomeShorthand,
    formatDetailedTimestamp,
    formatEntryTimestamp,
    formatFileKindLabel,
    formatFileSize,
    formatFolderItemCount,
    formatPluginError,
    getParentPath,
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
    sortEntries,
} from "../ui/file_browser_model.js";
import { createPreviewPlaceholderSvg, createUiIcon } from "../ui/file_icons.js";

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
    const smallIcon = createUiIcon(doc, "folder", "sf-row-icon");
    assert.equal(smallIcon.tagName, "SVG");
    const docsIcon = createUiIcon(doc, "documents", "sf-sidebar-icon");
    const fileFallbackIcon = createUiIcon(doc, "unknown-token", "sf-sidebar-icon");
    assert.notEqual(docsIcon.children.length, fileFallbackIcon.children.length);
    const musicIcon = createUiIcon(doc, "music", "sf-sidebar-icon");
    assert.equal(musicIcon.querySelectorAll("circle").length, 2);

    const folderPlaceholder = createPreviewPlaceholderSvg(
        doc,
        { extension: "", isDir: true, name: "pdf-0.1.0", path: "pdf-0.1.0" },
        "tile"
    );
    assert.equal(folderPlaceholder.tagName, "SVG");

    const zipPlaceholder = createPreviewPlaceholderSvg(doc, zipEntry, "preview");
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
