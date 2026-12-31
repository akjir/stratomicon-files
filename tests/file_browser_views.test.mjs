// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createInitialExplorerState } from "../ui/domain/file_browser_state.js";
import { buildPreviewCacheKey, resolveThumbnailTarget } from "../ui/domain/file_browser_thumbnail_policy.js";
import {
    EMPTY_STRING_SET,
    getExplorerStyleScope,
    getFirstElementChild,
    isPointInPositiveRect,
    resolveEventElement,
} from "../ui/domain/file_browser_ui_helpers.js";
import {
    computeGridColumnCount,
    computeVirtualWindow,
    LIST_HEADER_HEIGHT_PX,
    LIST_ROW_HEIGHT_PX,
    VIRTUALIZE_OVERSCAN_ROWS,
    VIRTUALIZE_THRESHOLD,
} from "../ui/domain/file_browser_virtualizer.js";
import { createExplorerThumbnailService } from "../ui/ops/file_browser_thumbnails.js";
import { openBatchRenameModal } from "../ui/views/file_browser_batch_rename_modal.js";
import {
    buildLeftFooterDom,
    buildLeftPanelDom,
    buildRightInspectorDom,
    nextViewModeInCycle,
    renderLeftFooterState,
    renderLeftSidebar,
    renderSortPopoverContent,
} from "../ui/views/file_browser_chrome_view.js";
import { resolveStageThumbnailBindingSpec } from "../ui/views/file_browser_inspector_preview.js";
import {
    disposeInspectorThumbnails,
    renderDetailsInspector,
} from "../ui/views/file_browser_inspector_view.js";
import { buildEntryContextMenu } from "../ui/views/file_browser_menus.js";
import {
    disposePaneVirtualizer,
    getPaneScrollContainer,
    scrollPaneCursorIntoView,
    syncPaneSelectionDom,
} from "../ui/views/file_browser_pane_content.js";
import { buildPaneDom, renderPane } from "../ui/views/file_browser_pane_view.js";
import { openEntryPreviewModal } from "../ui/views/file_browser_preview_modal.js";
import { buildSettingsDom, renderSettingsState } from "../ui/views/file_browser_settings_view.js";
import { createEntryRowIcon, createPreviewPlaceholderSvg, createUiIcon } from "../ui/views/file_icons.js";
import { createMockThumbnailsApi, MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

const CHEVRON_DOWN_POINTS = "6 9 12 15 18 9";
const CHEVRON_UP_POINTS = "18 15 12 9 6 15";
const UI_KIT = STRATOMICON_UI;
function createCapabilities(overrides = {}) {
    return {
        canChmod: false,
        canCompress: false,
        canCopy: true,
        canDeleteNonNom: true,
        canMoveFolder: true,
        canOpenTerminal: true,
        canOpenWith: true,
        canRecents: true,
        canReveal: false,
        canTrash: true,
        canWatch: false,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
        platform: "linux",
        ...overrides,
    };
}
function createEntry(overrides = {}) {
    const isDir = Boolean(overrides.isDir);
    const name = overrides.name ?? (isDir ? "docs" : "notes.txt");
    const path = overrides.path ?? `/home/stefan/${name}`;
    return {
        childCount: isDir ? 3 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : "txt",
        isDir,
        isExecutable: false,
        isHidden: false,
        isNom: false,
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: isDir ? "rwxr-xr-x" : "rw-r--r--",
        sizeBytes: isDir ? 0 : 512,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}
function createPaneModel(overrides = {}) {
    const entries = overrides.entries ?? [
        createEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" }),
        createEntry({ name: "notes.txt", path: "/home/stefan/notes.txt", sizeBytes: 512 }),
    ];
    const visibleRows =
        overrides.visibleRows ??
        entries.map((entry) => ({
            depth: 0,
            entry,
            expanded: false,
        }));
    return {
        canGoBack: true,
        canGoForward: false,
        canGoUp: true,
        capabilities: createCapabilities(),
        cursorId: null,
        cutPaths: new Set(),
        editingAddress: false,
        isFocused: true,
        isSplit: false,
        location: { kind: "directory", path: "/home/stefan", title: "Home" },
        openWithApps: [],
        paneId: "left",
        searchOpen: false,
        searchQuery: "",
        selectedAppId: null,
        selectedEntries: [],
        selectedIds: new Set(),
        truncated: false,
        viewMode: "list",
        visibleRows,
        ...overrides,
    };
}
function assertNoInjectedMarkup(root) {
    assert.equal(root.querySelector("img") === null, true, "untrusted filename must not inject <img> element");
    assert.equal(root.querySelector("script") === null, true, "untrusted filename must not inject <script> element");
    for (const node of root.querySelectorAll("svg")) {
        assert.equal(node.getAttribute("onload"), null, "SVG node must not carry inline onload handler");
        assert.equal(node.getAttribute("onerror"), null, "SVG node must not carry inline onerror handler");
    }
}
function assertListHeaderSortCase(documentObject, refs, sortCase) {
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            paneId: "right",
            sortBy: /** @type {any} */ (sortCase.sortBy),
            sortDirection: /** @type {any} */ (sortCase.sortDirection),
            viewMode: "list",
        })
    );
    const header = refs.contentHost.querySelector(".sf-list-header");
    assert.ok(header, `list header must render for sortBy=${sortCase.sortBy}`);
    assert.equal(header.getAttribute("role"), "row", "list header container must expose role=row");
    const nameHeader = header.querySelector('[data-sf-sort-column="name"]');
    const sizeHeader = header.querySelector('[data-sf-sort-column="size"]');
    const modifiedHeader = header.querySelector('[data-sf-sort-column="modified"]');
    assert.ok(nameHeader && sizeHeader && modifiedHeader, "all three sortable column headers must exist");
    for (const columnHeader of [nameHeader, sizeHeader, modifiedHeader]) {
        assert.equal(columnHeader.getAttribute("role"), "columnheader", "column wrapper must expose role=columnheader");
        const innerButton = columnHeader.querySelector("button");
        assert.ok(innerButton, "columnheader must wrap a sort button");
        assert.equal(innerButton.getAttribute("aria-sort"), null, "aria-sort must live on columnheader, not bare <button>");
    }

    const activeButtons = header.querySelectorAll(".sf-list-header-btn-active");
    if (sortCase.activeColumn === null) {
        assert.equal(activeButtons.length, 0, "sortBy=kind must not mark any list column active");
        assert.equal(nameHeader.getAttribute("aria-sort"), "none");
        assert.equal(sizeHeader.getAttribute("aria-sort"), "none");
        assert.equal(modifiedHeader.getAttribute("aria-sort"), "none");
        return;
    }
    assert.equal(activeButtons.length, 1, `exactly one column must be active for sortBy=${sortCase.sortBy}`);
    const activeHeader = header.querySelector(`[data-sf-sort-column="${sortCase.activeColumn}"]`);
    const activeButton = activeHeader?.querySelector("button");
    assert.equal(activeButton?.classList.contains("sf-list-header-btn-active"), true);
    assert.equal(activeHeader?.getAttribute("aria-sort"), sortCase.expectedAriaSort);
    assert.equal(activeButton?.querySelector("polyline")?.getAttribute("points"), sortCase.expectedChevron);
    if (sortCase.activeColumn !== "name") {
        assert.equal(nameHeader.getAttribute("aria-sort"), "none");
    }
    if (sortCase.activeColumn !== "size") {
        assert.equal(sizeHeader.getAttribute("aria-sort"), "none");
    }
    if (sortCase.activeColumn !== "modified") {
        assert.equal(modifiedHeader.getAttribute("aria-sort"), "none");
    }
}
function createVirtualRows(count) {
    const rows = [];
    for (let index = 0; index < count; index += 1) {
        const padded = String(index).padStart(3, "0");
        const entry = createEntry({
            modifiedAtMs: 1796551000000 + index * 1000,
            name: `entry-${padded}.txt`,
            path: `/home/stefan/entry-${padded}.txt`,
            sizeBytes: 256 + index,
        });
        rows.push({ depth: 0, entry, expanded: false });
    }
    return rows;
}
function readSpacerHeightPx(container, markerAttribute) {
    const spacer = container.querySelector(`[${markerAttribute}]`);
    if (!spacer) {
        return 0;
    }
    assert.equal(
        spacer.classList.contains("sf-virtual-spacer"),
        true,
        `spacer [${markerAttribute}] must carry sf-virtual-spacer class`
    );
    return Number.parseInt(String(spacer.style.height ?? "0"), 10);
}
function assertSearchHighlightAndSubpathForMode(documentObject, viewMode) {
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const nestedEntry = createEntry({
        name: "Report_Final.md",
        path: "/home/stefan/docs/specs/Report_Final.md",
        sizeBytes: 1024,
    });
    const rootEntry = createEntry({
        name: "Report_Root.md",
        path: "/home/stefan/Report_Root.md",
        sizeBytes: 256,
    });
    const subpathClass = viewMode === "grid" ? ".sf-grid-subpath" : ".sf-row-subpath";
    const nameClass = viewMode === "grid" ? ".sf-grid-name" : ".sf-row-name";

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan", title: "Home" },
            searchOpen: true,
            searchQuery: "report ext:md",
            viewMode,
            visibleRows: [
                { depth: 0, entry: nestedEntry, expanded: false },
                { depth: 0, entry: rootEntry, expanded: false },
            ],
        })
    );

    const nestedItem = refs.contentHost.querySelector(`[data-sf-entry-path="${nestedEntry.path}"]`);
    const rootItem = refs.contentHost.querySelector(`[data-sf-entry-path="${rootEntry.path}"]`);
    assert.ok(nestedItem && rootItem, `${viewMode} search view must render both matched entries`);

    const nestedSubpath = nestedItem.querySelector(subpathClass);
    assert.ok(nestedSubpath, `${viewMode} nested search hit must render ${subpathClass}`);
    assert.equal(nestedSubpath.textContent, "docs/specs");
    assert.equal(nestedSubpath.title, "docs/specs");
    assert.equal(
        rootItem.querySelector(subpathClass) === null,
        true,
        `${viewMode} direct child search hit must omit empty subpath`
    );

    const nestedNameNode = nestedItem.querySelector(nameClass);
    const marks = nestedNameNode?.querySelectorAll("mark") ?? [];
    assert.equal(marks.length, 1, `${viewMode} search highlight must wrap matched span in one <mark>`);
    assert.equal(marks[0].classList.contains("sf-search-mark"), true);
    assert.equal(marks[0].textContent, "Report", `${viewMode} highlight must preserve original casing`);
    assert.equal(nestedNameNode?.textContent, "Report_Final.md");

    // Recents view renders home-collapsed parent subpath without search <mark> nodes.
    const recentInHome = createEntry({
        name: "draft.txt",
        path: "/home/stefan/Documents/draft.txt",
    });
    const recentOutsideHome = createEntry({
        name: "manual.pdf",
        path: "/opt/shared/manual.pdf",
    });
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "recents", path: "", title: "Recents" },
            searchOpen: false,
            searchQuery: "",
            viewMode,
            visibleRows: [
                { depth: 0, entry: recentInHome, expanded: false },
                { depth: 0, entry: recentOutsideHome, expanded: false },
            ],
        })
    );
    const homeRecentItem = refs.contentHost.querySelector(`[data-sf-entry-path="${recentInHome.path}"]`);
    const externalRecentItem = refs.contentHost.querySelector(`[data-sf-entry-path="${recentOutsideHome.path}"]`);
    assert.equal(homeRecentItem?.querySelector(subpathClass)?.textContent, "~/Documents");
    assert.equal(externalRecentItem?.querySelector(subpathClass)?.textContent, "/opt/shared");
    assert.equal(refs.contentHost.querySelectorAll("mark").length, 0, `${viewMode} Recents must not emit <mark>`);

    // XSS payload in filename, subpath, and search query stays inert under <mark> highlighting.
    const xssEntry = createEntry({
        name: '<img src=x onerror="alert(1)">_<script>evil().txt',
        path: '/home/stefan/<svg onload="alert(2)">/<img src=x onerror="alert(1)">_<script>evil().txt',
    });
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan", title: "Home" },
            searchOpen: true,
            searchQuery: "<img script",
            viewMode,
            visibleRows: [{ depth: 0, entry: xssEntry, expanded: false }],
        })
    );
    assertNoInjectedMarkup(refs.root);
    const xssItem = refs.contentHost.querySelector("[data-sf-entry-path]");
    assert.ok(xssItem, `${viewMode} XSS search entry must mount in contentHost`);
    assert.equal(xssItem.getAttribute("data-sf-entry-path"), xssEntry.path);
    const xssMarks = xssItem.querySelectorAll("mark");
    assert.equal(xssMarks.length, 2, `${viewMode} XSS multi-token highlight must match <img and script tokens`);
    assert.deepEqual(
        xssMarks.map((mark) => mark.textContent),
        ["<img", "script"]
    );
    assert.equal(
        xssMarks.every((mark) => mark.classList.contains("sf-search-mark")),
        true,
        `${viewMode} every highlight <mark> must carry sf-search-mark class`
    );
    assert.equal(xssItem.querySelector(subpathClass)?.textContent, '<svg onload="alert(2)">');

    // Plain directory browsing without active search omits subpaths and <mark> elements.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan", title: "Home" },
            searchOpen: false,
            searchQuery: "",
            viewMode,
            visibleRows: [{ depth: 0, entry: nestedEntry, expanded: false }],
        })
    );
    assert.equal(
        refs.contentHost.querySelector(subpathClass) === null,
        true,
        `${viewMode} non-search view must omit subpath`
    );
    assert.equal(refs.contentHost.querySelectorAll("mark").length, 0, `${viewMode} non-search view must omit <mark>`);
}
function assertEntryStateIndicatorsForMode(documentObject, viewMode) {
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const hiddenFlaggedFile = createEntry({
        isDir: false,
        isExecutable: true,
        isHidden: true,
        isReadonly: true,
        isSymlink: true,
        name: ".run-link.sh",
        path: "/home/stefan/.run-link.sh",
        symlinkTarget: "/opt/bin/run.sh",
    });
    const symlinkNoTargetFolder = createEntry({
        isDir: true,
        isExecutable: true,
        isHidden: false,
        isReadonly: true,
        isSymlink: true,
        name: "linked-dir",
        path: "/home/stefan/linked-dir",
        symlinkTarget: null,
    });
    const plainFile = createEntry({
        isDir: false,
        isExecutable: false,
        isHidden: false,
        isReadonly: false,
        isSymlink: false,
        name: "plain.txt",
        path: "/home/stefan/plain.txt",
    });

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            viewMode,
            visibleRows: [
                { depth: 0, entry: hiddenFlaggedFile, expanded: false },
                { depth: 0, entry: symlinkNoTargetFolder, expanded: false },
                { depth: 0, entry: plainFile, expanded: false },
            ],
        })
    );

    const flagsWrapperClass = viewMode === "grid" ? ".sf-grid-flags" : ".sf-entry-flags";
    const fileItem = refs.contentHost.querySelector(`[data-sf-entry-path="${hiddenFlaggedFile.path}"]`);
    const folderItem = refs.contentHost.querySelector(`[data-sf-entry-path="${symlinkNoTargetFolder.path}"]`);
    const plainItem = refs.contentHost.querySelector(`[data-sf-entry-path="${plainFile.path}"]`);
    assert.ok(fileItem && folderItem && plainItem, `${viewMode} must mount all state indicator entries`);

    assert.equal(fileItem.classList.contains("sf-item-hidden"), true, `${viewMode} hidden file must carry .sf-item-hidden`);
    assert.equal(folderItem.classList.contains("sf-item-hidden"), false);
    assert.equal(plainItem.classList.contains("sf-item-hidden"), false);

    assert.ok(fileItem.querySelector(flagsWrapperClass), `${viewMode} flagged file must render ${flagsWrapperClass}`);
    const fileSymlinkFlag = fileItem.querySelector('[data-sf-flag="symlink"]');
    const fileExecutableFlag = fileItem.querySelector('[data-sf-flag="executable"]');
    const fileReadonlyFlag = fileItem.querySelector('[data-sf-flag="readonly"]');
    assert.equal(fileSymlinkFlag?.title, "Symlink -> /opt/bin/run.sh");
    assert.equal(fileExecutableFlag?.title, "Executable");
    assert.equal(fileExecutableFlag?.classList.contains("sf-entry-flag-exec"), true);
    assert.equal(fileReadonlyFlag?.title, "Read-only");

    const folderSymlinkFlag = folderItem.querySelector('[data-sf-flag="symlink"]');
    assert.equal(folderSymlinkFlag?.title, "Symlink", `${viewMode} symlink without target must use generic title`);
    assert.equal(
        folderItem.querySelector('[data-sf-flag="executable"]') === null,
        true,
        `${viewMode} directories must never render executable badge`
    );
    const readonlyFlag = folderItem.querySelector('[data-sf-flag="readonly"]');
    assert.equal(readonlyFlag?.title, "Read-only");

    assert.equal(
        plainItem.querySelector(flagsWrapperClass) === null,
        true,
        `${viewMode} plain file must omit flag wrapper`
    );
    assert.equal(plainItem.querySelector("[data-sf-flag]") === null, true);
}
function assertVirtualizationForMode(documentObject, viewMode) {
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);
    refs.body.clientWidth = 680;
    refs.body.clientHeight = 400;

    const totalCount = VIRTUALIZE_THRESHOLD + 200;
    const rows = createVirtualRows(totalCount);

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            viewMode,
            visibleRows: rows,
        })
    );

    const scrollContainer = refs.body;
    assert.ok(scrollContainer, `${viewMode} must provide an active scroll container`);

    const initialMounted = refs.contentHost.querySelectorAll("[data-sf-entry-path]");
    assert.ok(
        initialMounted.length > 0 && initialMounted.length < totalCount / 4,
        `${viewMode} initial virtualized mount (${initialMounted.length}) must stay strictly bounded below ${totalCount}`
    );
    assert.equal(readSpacerHeightPx(refs.contentHost, "data-sf-virtual-top"), 0);
    const initialBottomSpacer = readSpacerHeightPx(refs.contentHost, "data-sf-virtual-bottom");
    assert.ok(initialBottomSpacer > 0, `${viewMode} initial bottom spacer must be positive`);
    assert.ok(refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`));
    assert.equal(refs.contentHost.querySelector(`[data-sf-entry-path="${rows[350].entry.path}"]`) === null, true);

    // Sync selection and cursor for unmounted entries (350 and 351), then scroll to verify liveSelection rendering.
    syncPaneSelectionDom(refs, {
        cursorId: rows[350].entry.path,
        cutPaths: new Set([rows[351].entry.path]),
        selectedIds: new Set([rows[350].entry.path, rows[351].entry.path]),
    });

    const targetScrollTop = viewMode === "grid" ? 18 + Math.floor(350 / 4) * 192 : 32 + 350 * 31;
    scrollContainer.scrollTop = targetScrollTop;
    scrollContainer.dispatchEvent({ type: "scroll" });

    const scrolledMounted = refs.contentHost.querySelectorAll("[data-sf-entry-path]");
    assert.ok(
        scrolledMounted.length > 0 && scrolledMounted.length < totalCount / 4,
        `${viewMode} scrolled virtualized mount (${scrolledMounted.length}) must remain strictly bounded`
    );
    const scrolledTopSpacer = readSpacerHeightPx(refs.contentHost, "data-sf-virtual-top");
    const scrolledBottomSpacer = readSpacerHeightPx(refs.contentHost, "data-sf-virtual-bottom");
    assert.ok(scrolledTopSpacer > 0, `${viewMode} top spacer must grow after scrolling down`);
    assert.ok(
        scrolledBottomSpacer < initialBottomSpacer,
        `${viewMode} bottom spacer (${scrolledBottomSpacer}) must shrink from ${initialBottomSpacer}`
    );
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`) === null,
        true,
        `${viewMode} row 0 must unmount after scrolling deep into list`
    );

    const selectedNode = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[350].entry.path}"]`);
    const cutNode = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[351].entry.path}"]`);
    assert.ok(selectedNode && cutNode, `${viewMode} scrolled slice must mount entries 350 and 351`);
    assert.equal(selectedNode.classList.contains("sf-item-selected"), true, `${viewMode} liveSelection must style selected`);
    assert.equal(selectedNode.classList.contains("sf-item-cursor"), true, `${viewMode} liveSelection must style cursor`);
    assert.equal(selectedNode.getAttribute("aria-selected"), "true");
    assert.equal(cutNode.classList.contains("sf-item-selected"), true);
    assert.equal(cutNode.classList.contains("sf-item-cut"), true, `${viewMode} liveSelection must style cut item`);

    // Scroll back to top so entry 390 is unmounted, then verify scrollPaneCursorIntoView scrolls and mounts it.
    scrollContainer.scrollTop = 0;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[390].entry.path}"]`) === null,
        true,
        `${viewMode} entry 390 must be unmounted at top before scrollPaneCursorIntoView`
    );

    scrollPaneCursorIntoView(refs, rows[390].entry.path);
    assert.ok(scrollContainer.scrollTop > 0, `${viewMode} scrollPaneCursorIntoView must advance scrollTop`);
    assert.ok(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[390].entry.path}"]`),
        `${viewMode} scrollPaneCursorIntoView must mount unmounted entry 390`
    );

    // disposePaneVirtualizer detaches the scroll listener cleanly so subsequent scroll events become no-ops.
    assert.equal(
        scrollContainer.listeners.get("scroll")?.size ?? 0,
        1,
        `${viewMode} active virtualizer must attach one scroll listener`
    );
    const mountedFirstBeforeDispose = refs.contentHost
        .querySelector("[data-sf-entry-path]")
        ?.getAttribute("data-sf-entry-path");
    disposePaneVirtualizer(refs.contentHost);
    assert.equal(
        scrollContainer.listeners.get("scroll")?.size ?? 0,
        0,
        `${viewMode} disposePaneVirtualizer must detach scroll listener`
    );
    scrollContainer.scrollTop = 0;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(
        refs.contentHost.querySelector("[data-sf-entry-path]")?.getAttribute("data-sf-entry-path"),
        mountedFirstBeforeDispose,
        `${viewMode} disposed virtualizer must ignore later scroll events`
    );
    disposePaneVirtualizer(refs.contentHost);
}

test("inspector disables primary CTA for trashed folders, trashed files, and System-FS without canOpenWith", () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [],
        selectedEntries: [],
    });
    assert.ok(container.querySelector(".sf-inspector-empty"));

    // Trashed folder must have disabled primary CTA to prevent Quick Preview reopen loop.
    const trashedFolder = createEntry({
        childCount: 2,
        isDir: true,
        name: "old-folder",
        originalPath: "/home/stefan/old-folder",
        path: "/home/stefan/.local/share/Trash/files/old-folder",
        trashId: "trash-dir-1",
    });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [],
        selectedEntries: [trashedFolder],
    });
    const trashedFolderCta = container.querySelector("[data-sf-inspector-open]");
    assert.ok(trashedFolderCta);
    assert.equal(trashedFolderCta.disabled, true, "trashed folder primary CTA must be disabled");
    assert.ok(container.textContent.includes("/home/stefan/old-folder"));

    // Normal folder remains enabled even when System-FS lacks canOpenWith.
    const normalFolder = createEntry({ childCount: 0, isDir: true, name: "projects", path: "/home/stefan/projects" });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: false }),
        openWithApps: [],
        selectedEntries: [normalFolder],
    });
    const normalFolderCta = container.querySelector("[data-sf-inspector-open]");
    assert.ok(normalFolderCta);
    assert.equal(normalFolderCta.disabled, false, "non-trashed folder CTA must remain enabled");
    assert.ok(normalFolderCta.textContent.includes("Open folder"));
    assert.equal(container.querySelector("[data-sf-opens-with]") === null, true);

    // Trashed file disables both CTA and Opens With selector.
    const trashedFile = createEntry({
        name: "deleted.txt",
        originalPath: "/home/stefan/deleted.txt",
        path: "/home/stefan/.local/share/Trash/files/deleted.txt",
        trashId: "trash-file-1",
    });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: true }),
        openWithApps: [{ id: "nvim", isDefault: true, name: "Neovim" }],
        selectedEntries: [trashedFile],
    });
    assert.equal(container.querySelector("[data-sf-inspector-open]")?.disabled, true);
    assert.equal(container.querySelector("[data-sf-opens-with]")?.disabled, true);

    // System-FS file without canOpenWith disables CTA and selector.
    const readonlySymlinkFile = createEntry({
        isReadonly: true,
        isSymlink: true,
        name: "link.txt",
        permissionsText: null,
        symlinkTarget: "/opt/docs/readme.txt",
    });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: false }),
        openWithApps: [],
        selectedEntries: [readonlySymlinkFile],
    });
    assert.equal(container.querySelector("[data-sf-inspector-open]")?.disabled, true);
    assert.equal(container.querySelector("[data-sf-opens-with]")?.disabled, true);
    assert.ok(container.textContent.includes("/opt/docs/readme.txt"));
    assert.ok(container.textContent.includes("r--r--r--"));

    // Vault mode file with canOpenWith: false keeps Open externally enabled.
    const vaultFile = createEntry({
        name: "vault-note.md",
        path: "vault-note.md",
        permissionsText: null,
    });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: false, homeLabel: "Vault", mode: "vault" }),
        openWithApps: [],
        selectedEntries: [vaultFile],
    });
    const vaultCta = container.querySelector("[data-sf-inspector-open]");
    assert.ok(vaultCta);
    assert.equal(vaultCta.disabled, false);
    assert.ok(vaultCta.textContent.includes("Open externally"));
    assert.ok(container.textContent.includes("Standard"));
});

test("renderMultiSelectionInspector ignores NaN, Infinity, negative, and non-numeric sizeBytes", () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const entries = [
        createEntry({ isDir: true, name: "folder-a", path: "/home/stefan/folder-a", sizeBytes: 9999 }),
        createEntry({ name: "valid-1.txt", path: "/home/stefan/valid-1.txt", sizeBytes: 512 }),
        createEntry({ name: "valid-2.txt", path: "/home/stefan/valid-2.txt", sizeBytes: 1024 }),
        createEntry({ name: "nan.txt", path: "/home/stefan/nan.txt", sizeBytes: Number.NaN }),
        createEntry({ name: "inf.txt", path: "/home/stefan/inf.txt", sizeBytes: Number.POSITIVE_INFINITY }),
        createEntry({ name: "neg-inf.txt", path: "/home/stefan/neg-inf.txt", sizeBytes: Number.NEGATIVE_INFINITY }),
        createEntry({ name: "negative.txt", path: "/home/stefan/negative.txt", sizeBytes: -4096 }),
        createEntry({ name: "zero.txt", path: "/home/stefan/zero.txt", sizeBytes: 0 }),
        createEntry({ name: "string-size.txt", path: "/home/stefan/string-size.txt", sizeBytes: /** @type {any} */ ("500") }),
    ];

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [],
        selectedEntries: entries,
    });

    assert.equal(container.querySelector(".sf-inspector-title")?.textContent, "9 items selected");
    assert.equal(
        container.querySelector(".sf-inspector-subtitle")?.textContent,
        "1 folders · 8 files · 1.5 KB",
        "invalid sizeBytes must not poison multi-selection byte total"
    );
});

test("inspector preserves <select data-sf-opens-with> DOM identity and focus on same-entry updates", () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const fileEntry = createEntry({ name: "report.md", path: "/home/stefan/report.md", sizeBytes: 2048 });
    const apps = [
        { id: "nvim", isDefault: true, name: "Neovim" },
        { id: "code", isDefault: false, name: "VS Code" },
    ];
    const capabilities = createCapabilities({ canOpenWith: true });

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: null,
        selectedEntries: [fileEntry],
    });

    const originalSelect = container.querySelector("[data-sf-opens-with]");
    const originalButton = container.querySelector("[data-sf-inspector-open]");
    assert.ok(originalSelect && originalButton);
    assert.equal(originalSelect.value, "nvim");
    assert.ok(originalButton.textContent.includes("Open with Neovim"));

    originalSelect.focus();
    assert.equal(documentObject.activeElement === originalSelect, true);

    // Changing only selectedAppId must update select & CTA in place without rebuilding DOM or losing focus.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [fileEntry],
    });
    assert.ok(
        container.querySelector("[data-sf-opens-with]") === originalSelect,
        "<select> node must be preserved on selectedAppId-only update"
    );
    assert.ok(
        container.querySelector("[data-sf-inspector-open]") === originalButton,
        "primary CTA button node must be preserved on selectedAppId-only update"
    );
    assert.ok(documentObject.activeElement === originalSelect, "keyboard focus must remain on <select>");
    assert.equal(originalSelect.value, "code");
    assert.ok(originalButton.textContent.includes("Open with VS Code"));
    assert.ok(originalButton.querySelector(".sf-cta-return"), "return arrow badge must stay intact");

    // Identical re-render preserves DOM nodes untouched.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry }],
    });
    assert.ok(container.querySelector("[data-sf-opens-with]") === originalSelect);

    // Changing openWithApps list updates <select> options and CTA in place without rebuilding inspector DOM.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [...apps, { id: "gedit", isDefault: false, name: "Text Editor" }],
        selectedAppId: "gedit",
        selectedEntries: [fileEntry],
    });
    const updatedSelect = container.querySelector("[data-sf-opens-with]");
    assert.equal(updatedSelect === originalSelect, true, "changed openWithApps must preserve <select> in place");
    assert.equal(documentObject.activeElement === originalSelect, true, "changed openWithApps must preserve focus on <select>");
    assert.equal(container.querySelector("[data-sf-inspector-open]") === originalButton, true, "changed openWithApps must preserve CTA button");
    assert.equal(updatedSelect.value, "gedit");
    assert.equal(updatedSelect.children.length, 3);
    assert.equal(originalButton.textContent.includes("Open with Text Editor"), true);

    // Changing volatile entry metadata (sizeBytes, modifiedAtMs, createdAtMs, permissionsText)
    // updates subtitle and <dd> cells in place without rebuilding <select> or stealing focus.
    updatedSelect.focus();
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [
            {
                ...fileEntry,
                createdAtMs: 1796600000000,
                modifiedAtMs: 1796700000000,
                permissionsText: "rwxr-xr-x",
                sizeBytes: 4096,
            },
        ],
    });
    const metadataUpdatedSelect = container.querySelector("[data-sf-opens-with]");
    assert.equal(
        metadataUpdatedSelect === updatedSelect,
        true,
        "volatile metadata refresh must preserve <select data-sf-opens-with> DOM identity"
    );
    assert.equal(
        documentObject.activeElement === updatedSelect,
        true,
        "volatile metadata refresh must preserve keyboard focus on <select>"
    );
    assert.ok(container.textContent.includes("4.0 KB"));
    assert.ok(container.textContent.includes("rwxr-xr-x"));

    // Detaching cached CTA or select inside non-empty container invalidates cache cleanly.
    container.querySelector("[data-sf-inspector-open]")?.remove();
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry, sizeBytes: 4096 }],
    });
    assert.ok(container.querySelector("[data-sf-inspector-open]"), "detached CTA must trigger clean rebuild");

    container.querySelector("[data-sf-opens-with]")?.remove();
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry, sizeBytes: 4096 }],
    });
    assert.ok(container.querySelector("[data-sf-opens-with]"), "detached select must trigger clean rebuild");

    // showPrimaryButton: false omits primary CTA footer and preserves <select> across updates.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        inQuickPreview: true,
        openWithApps: apps,
        selectedAppId: "nvim",
        selectedEntries: [fileEntry],
        showPrimaryButton: false,
    });
    assert.equal(container.querySelector("[data-sf-inspector-open]") === null, true);
    const noCtaSelect = container.querySelector("[data-sf-opens-with]");
    assert.ok(noCtaSelect);
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        inQuickPreview: true,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [fileEntry],
        showPrimaryButton: false,
    });
    assert.ok(container.querySelector("[data-sf-opens-with]") === noCtaSelect);
    assert.equal(noCtaSelect.value, "code");

    // External container wipe must not serve stale cached DOM.
    container.replaceChildren();
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry, sizeBytes: 4096 }],
    });
    assert.ok(container.querySelector("[data-sf-opens-with]"), "wiped container must rebuild cleanly");

    // Same-length external replacement when both CTA and <select> are absent still triggers rebuild via rootElement check.
    const dirEntry = createEntry({ isDir: true, name: "quick-dir", path: "/home/stefan/quick-dir" });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [dirEntry],
        showPrimaryButton: false,
    });
    assert.equal(container.querySelector("[data-sf-inspector-open]") === null, true);
    assert.ok(container.querySelector(".sf-inspector-stage"));
    const foreignNode = documentObject.createElement("span");
    container.replaceChildren(foreignNode);
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [dirEntry],
        showPrimaryButton: false,
    });
    assert.ok(container.querySelector(".sf-inspector-stage"), "foreign firstElementChild must invalidate inspector cache");
});

test("inspector keeps untrusted XSS filenames and metadata inert", () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const xssEntry = createEntry({
        isSymlink: true,
        name: '<img src=x onerror="alert(1)"><svg onload=alert(2)>.png',
        path: '/home/stefan/<img src=x onerror="alert(1)">.png',
        symlinkTarget: "<script>alert(3)</script>",
    });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [{ id: "evil", isDefault: true, name: "<img src=x onerror=alert(4)>" }],
        selectedEntries: [xssEntry],
    });
    assertNoInjectedMarkup(container);
    assert.ok(container.textContent.includes('<img src=x onerror="alert(1)">'));
    assert.ok(container.textContent.includes("<script>alert(3)</script>"));

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [],
        selectedEntries: [xssEntry, createEntry({ name: "<script>bad()</script>", path: "/home/stefan/b" })],
    });
    assertNoInjectedMarkup(container);
});

test("chrome view guards VIEW_MODE_CYCLE_META against prototype keys and preserves footer SVG across no-op renders", () => {
    const documentObject = new MockDocument();
    const footerRefs = buildLeftFooterDom(documentObject, UI_KIT);
    documentObject.body.appendChild(footerRefs.root);

    assert.equal(nextViewModeInCycle("list"), "grid");
    assert.equal(nextViewModeInCycle("grid"), "list");
    assert.equal(nextViewModeInCycle(/** @type {any} */ ("columns")), "grid");

    for (const unsafeMode of ["columns", "constructor", "toString", "__proto__", "valueOf", "hasOwnProperty", "", null, undefined]) {
        assert.equal(
            nextViewModeInCycle(/** @type {any} */ (unsafeMode)),
            "grid",
            `unsafe mode ${String(unsafeMode)} must fall back to list -> grid`
        );
        renderLeftFooterState(documentObject, UI_KIT, footerRefs, /** @type {any} */ (unsafeMode));
        assert.equal(footerRefs.viewModeButton.title, "Show as grid");
        assert.equal(footerRefs.viewModeButton.getAttribute("aria-label"), "Show as grid");
        assert.equal(footerRefs.viewModeButton.children.length, 1);
    }

    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "grid");
    assert.equal(footerRefs.viewModeButton.title, "Show as list");
    const gridIconNode = footerRefs.viewModeButton.children[0];
    assert.ok(gridIconNode);

    // Same-mode re-render must preserve the existing SVG icon node.
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "grid");
    assert.ok(
        footerRefs.viewModeButton.children[0] === gridIconNode,
        "unchanged footer view mode must preserve SVG DOM node"
    );

    // Switching mode updates icon and label.
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "list");
    assert.equal(footerRefs.viewModeButton.title, "Show as grid");
    assert.ok(footerRefs.viewModeButton.children[0] !== gridIconNode);

    // Clearing children or replacing with a foreign node externally forces rebuild on same mode.
    footerRefs.viewModeButton.replaceChildren(documentObject.createElement("span"));
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "list");
    assert.equal(footerRefs.viewModeButton.children.length, 1);
    assert.equal(footerRefs.viewModeButton.children[0].tagName, "SVG");
});

test("renderLeftSidebar normalizes active-place paths, preserves DOM on unchanged renders, and gates Trash view", () => {
    const documentObject = new MockDocument();
    const sidebarRefs = buildLeftPanelDom(documentObject, UI_KIT);
    documentObject.body.appendChild(sidebarRefs.root);

    const places = [
        { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
        { icon: "documents", id: "docs", kind: "user_dir", label: "Documents", path: "/home/stefan/Documents" },
    ];

    // Trailing slash on POSIX path must still highlight matching place without explicit capabilities.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan/Documents/", title: "Documents" },
        places,
    });
    const docsPlaceBtn = sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    assert.ok(docsPlaceBtn);
    assert.equal(
        docsPlaceBtn.classList.contains("sf-sidebar-item-active"),
        true,
        "trailing slash POSIX path must match sidebar place"
    );

    const firstSvg = docsPlaceBtn.querySelector("svg");
    const trashBtn = sidebarRefs.viewsList.querySelector('[data-sf-view-kind="trash"]');
    assert.ok(firstSvg && trashBtn);
    assert.equal(trashBtn.getAttribute("data-sf-drop-trash"), "true");

    // Unchanged selection-only re-render preserves exact DOM nodes without teardown.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan/Documents/", title: "Documents" },
        places,
    });
    assert.ok(
        sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]') === docsPlaceBtn,
        "unchanged sidebar state must preserve place button node"
    );
    assert.ok(docsPlaceBtn.querySelector("svg") === firstSvg, "unchanged sidebar state must preserve SVG icon");
    assert.ok(
        sidebarRefs.viewsList.querySelector('[data-sf-view-kind="trash"]') === trashBtn,
        "unchanged sidebar state must preserve view button node"
    );

    // Replacing placesList with foreign nodes of the same count must still bypass cache and rebuild cleanly.
    sidebarRefs.placesList.replaceChildren(
        documentObject.createElement("span"),
        documentObject.createElement("span")
    );
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan/Documents/", title: "Documents" },
        mode: "system",
        places,
    });
    assert.equal(sidebarRefs.placesList.children.length, 2, "tampered placesList must rebuild");
    assert.equal(sidebarRefs.placesList.children[0].tagName, "BUTTON");

    // Empty places array still renders VIEWS cleanly.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "", title: "Vault" },
        mode: "vault",
        places: [],
    });
    assert.equal(sidebarRefs.placesList.children.length, 0);
    assert.equal(sidebarRefs.viewsList.children.length, 2);

    // Windows mixed slashes, drive-letter case, and case-insensitive subpath match highlight place.
    const windowsPlaces = [
        { icon: "home", id: "win-home", kind: "home", label: "Stefan", path: "C:\\Users\\Stefan" },
        { icon: "documents", id: "win-docs", kind: "user_dir", label: "Documents", path: "C:\\Users\\Stefan\\Documents" },
    ];
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "c:/users/stefan/documents/", title: "Documents" },
        mode: "system",
        places: windowsPlaces,
    });
    const winDocsBtn = sidebarRefs.placesList.querySelector('[data-sf-place-path="C:\\Users\\Stefan\\Documents"]');
    assert.ok(winDocsBtn);
    assert.equal(
        winDocsBtn.classList.contains("sf-sidebar-item-active"),
        true,
        "Windows mixed-separator / case-folded path must match sidebar place"
    );

    // Vault trailing slash normalization on pinned place.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "notes/", title: "notes" },
        capabilities: createCapabilities({ mode: "vault" }),
        places: [{ icon: "folder", id: "notes", kind: "pinned", label: "notes", path: "notes" }],
    });
    const pinnedNotesButton = sidebarRefs.pinnedList.querySelector('[data-sf-place-path="notes"]');
    assert.ok(pinnedNotesButton, "pinned vault place must render in pinnedList");
    assert.equal(
        pinnedNotesButton.getAttribute("data-sf-pinned-path"),
        "notes",
        "pinned sidebar button must carry data-sf-pinned-path"
    );
    assert.equal(
        pinnedNotesButton.classList.contains("sf-sidebar-item-active"),
        true,
        "vault path with trailing slash must match pinned place"
    );

    // Trash view visibility gating via showTrash: false vs true.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "recents", path: "", title: "Recents" },
        places,
        showTrash: false,
    });
    assert.equal(sidebarRefs.viewsList.querySelector('[data-sf-view-kind="trash"]') === null, true);
    assert.equal(
        sidebarRefs.viewsList.querySelector('[data-sf-view-kind="recents"]')?.classList.contains("sf-sidebar-item-active"),
        true
    );

    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "trash", path: "", title: "Trash" },
        places,
        showTrash: true,
    });
    assert.equal(
        sidebarRefs.viewsList.querySelector('[data-sf-view-kind="trash"]')?.classList.contains("sf-sidebar-item-active"),
        true
    );
});

test("chrome view renders Settings card, Sort popover, and Right inspector shell cleanly", () => {
    const documentObject = new MockDocument();
    const settingsRefs = buildSettingsDom(documentObject, UI_KIT);
    const rightRefs = buildRightInspectorDom(documentObject, UI_KIT);
    assert.ok(rightRefs.body.getAttribute("data-sf-right-inspector-body") === "true");

    renderSettingsState(settingsRefs, {
        capabilities: createCapabilities({
            canOpenTerminal: true,
            canOpenWith: true,
            canTrash: true,
            canWrite: true,
            mode: "system",
            platform: "linux",
        }),
        config: {
            foldersFirst: false,
            hiddenPlaces: ["/home/stefan/Music"],
            pinnedPaths: [],
            showHidden: true,
            sortBy: "size",
            startSplit: true,
            viewMode: "grid",
        },
    });
    assert.equal(settingsRefs.root.classList.contains("skit-card"), true);
    assert.equal(settingsRefs.sortSelect.classList.contains("skit-select"), true);
    assert.equal(settingsRefs.viewModeSelect.classList.contains("skit-select"), true);
    assert.deepEqual(
        [...settingsRefs.viewModeSelect.children].map((opt) => opt.value),
        ["list", "grid"],
        "Settings view mode selector must expose only List and Grid"
    );
    assert.equal(settingsRefs.resetHiddenButton.classList.contains("skit-btn"), true);
    assert.equal(settingsRefs.foldersFirstToggle.button.getAttribute("role"), "switch");
    assert.equal(settingsRefs.hiddenToggle.button.getAttribute("role"), "switch");
    assert.equal("startSplitToggle" in settingsRefs, false);
    assert.equal(settingsRefs.sortSelect.value, "size");
    assert.equal(settingsRefs.viewModeSelect.value, "grid");
    assert.equal(settingsRefs.foldersFirstToggle.isChecked(), false);
    assert.equal(settingsRefs.foldersFirstToggle.button.getAttribute("aria-checked"), "false");
    assert.equal(settingsRefs.hiddenToggle.isChecked(), true);
    assert.equal(settingsRefs.hiddenToggle.button.getAttribute("aria-checked"), "true");
    assert.equal(settingsRefs.resetHiddenButton.disabled, false);
    assert.equal(
        settingsRefs.root.querySelector('[data-settings-scope-badge="device"]')?.textContent,
        "This device",
        "Settings card must display This device scope badge"
    );
    assert.ok(settingsRefs.modeNote.textContent.includes("Read, Write, Trash, Launch"));
    assert.ok(
        settingsRefs.modeNote.textContent.includes("Preferences apply to this device."),
        "Desktop System-FS note must reflect device-scoped settings"
    );
    assert.equal(
        settingsRefs.modeNote.textContent.includes("config.nom"),
        false,
        "Settings card copy must not reference retired config.nom persistence"
    );

    renderSettingsState(settingsRefs, {
        capabilities: createCapabilities({
            canOpenTerminal: false,
            canOpenWith: false,
            canTrash: false,
            canWrite: false,
            mode: "vault",
        }),
        config: {
            foldersFirst: true,
            hiddenPlaces: [],
            pinnedPaths: [],
            showHidden: false,
            sortBy: "name",
            startSplit: false,
            viewMode: "list",
        },
    });
    assert.equal(settingsRefs.resetHiddenButton.disabled, true);
    assert.ok(settingsRefs.modeNote.textContent.includes("Backend: Vault mode"));

    const popoverHost = documentObject.createElement("div");
    let chosenSort = null;
    let toggledFolders = 0;
    renderSortPopoverContent(documentObject, UI_KIT, popoverHost, {
        foldersFirst: true,
        onSelectSort: (nextSort) => {
            chosenSort = nextSort;
        },
        onToggleFoldersFirst: () => {
            toggledFolders += 1;
        },
        sortBy: "newest",
    });
    const newestItem = popoverHost.querySelector('[data-sf-sort-option="newest"]');
    const sizeItem = popoverHost.querySelector('[data-sf-sort-option="size"]');
    const foldersItem = popoverHost.querySelector("[data-sf-sort-folders-first]");
    assert.equal(newestItem?.getAttribute("aria-checked"), "true");
    assert.equal(foldersItem?.getAttribute("aria-checked"), "true");
    sizeItem?.click();
    foldersItem?.click();
    assert.equal(chosenSort, "size");
    assert.equal(toggledFolders, 1);
});

test("pane view treats whitespace-only searchQuery as inactive across list chevrons, search strip, and empty state", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const folder = createEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" });
    const child = createEntry({ name: "guide.md", path: "/home/stefan/docs/guide.md", sizeBytes: 120 });

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            searchOpen: true,
            searchQuery: "   ",
            visibleRows: [
                { depth: 0, entry: folder, expanded: true },
                { depth: 1, entry: child, expanded: false },
            ],
        })
    );

    const expandChevron = refs.contentHost.querySelector('[data-sf-expand-dir="/home/stefan/docs"]');
    assert.ok(expandChevron, "whitespace-only searchQuery must NOT hide folder tree chevrons");
    assert.equal(expandChevron.getAttribute("aria-expanded"), "true");
    assert.equal(refs.searchCount.textContent, "", "whitespace-only searchQuery must NOT show match count");
    assert.equal(refs.root.classList.contains("skit-surface-workspace"), true);
    assert.equal(refs.truncatedBanner.classList.contains("skit-banner-warn"), true);
    assert.equal(refs.emptyTrashButton.classList.contains("skit-btn-danger"), true);
    assert.equal(refs.backButton.classList.contains("skit-icon-btn-sm"), true);
    assert.equal(refs.searchToggleButton.classList.contains("skit-icon-btn-tab"), true);
    assert.equal(refs.addressInput.classList.contains("skit-input"), true);
    assert.equal(refs.addressInput.classList.contains("skit-mono"), true);
    assert.equal(refs.searchCount.classList.contains("skit-tabular"), true);
    assert.equal(refs.backButton.querySelector("svg")?.getAttribute("stroke-width"), "1.8");
    assert.equal(expandChevron.querySelector("svg")?.classList.contains("skit-icon-sm"), true);
    assert.equal(refs.searchInput.value, "   ");

    const childRow = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/docs/guide.md"]');
    assert.equal(childRow?.style.paddingLeft, "30px", "depth 1 row must indent by 12 + 18px");

    // Empty folder with whitespace-only query must show folder empty note, not search empty note.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            searchOpen: true,
            searchQuery: "   \t  ",
            visibleRows: [],
        })
    );
    assert.equal(
        refs.contentHost.querySelector(".sf-empty-state")?.textContent,
        "This folder is empty.",
        "whitespace-only searchQuery must show folder empty note"
    );

    // Non-empty search query hides chevrons, displays match count, and shows search empty note when empty.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            searchOpen: true,
            searchQuery: "docs",
            visibleRows: [{ depth: 0, entry: folder, expanded: false }],
        })
    );
    assert.equal(refs.contentHost.querySelector('[data-sf-expand-dir="/home/stefan/docs"]') === null, true);
    assert.equal(refs.searchCount.textContent, "1 match");

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            searchOpen: true,
            searchQuery: "missing",
            visibleRows: [],
        })
    );
    assert.equal(refs.contentHost.querySelector(".sf-empty-state")?.textContent, "No files match the current search.");
    assert.equal(refs.searchCount.textContent, "0 matches");

    // Empty Trash and Recents empty notes.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            capabilities: createCapabilities({ canTrash: false }),
            location: { kind: "trash", path: "", title: "Trash" },
            visibleRows: [],
        })
    );
    assert.ok(refs.contentHost.textContent.includes("system_fs:trash"));

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            capabilities: createCapabilities({ canTrash: true }),
            location: { kind: "trash", path: "", title: "Trash" },
            visibleRows: [],
        })
    );
    assert.equal(refs.contentHost.querySelector(".sf-empty-state")?.textContent, "Trash is empty.");

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "recents", path: "", title: "Recents" },
            visibleRows: [],
        })
    );
    assert.equal(refs.contentHost.querySelector(".sf-empty-state")?.textContent, "No recent files yet.");
});

test("renderPane hoists Date.now() once per render across List and Grid views", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const rows = [];
    for (let index = 0; index < 20; index += 1) {
        rows.push({
            depth: 0,
            entry: createEntry({
                modifiedAtMs: 1796551000000 + index * 1000,
                name: `file-${index}.txt`,
                path: `/home/stefan/file-${index}.txt`,
                sizeBytes: 100 + index,
            }),
            expanded: false,
        });
    }

    const originalDateNow = Date.now;
    let dateNowCalls = 0;
    try {
        Date.now = () => {
            dateNowCalls += 1;
            return 1796552000000;
        };
        renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode: "list", visibleRows: rows }));
        assert.equal(dateNowCalls, 1, "List renderPane must call Date.now() only once for all rows");

        dateNowCalls = 0;
        renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode: "grid", visibleRows: rows }));
        assert.equal(dateNowCalls, 1, "Grid renderPane must call Date.now() only once for all tiles");
        assert.equal(refs.contentHost.querySelectorAll(".sf-grid-tile").length, 20);
        assert.equal(refs.contentHost.querySelectorAll(".sf-placeholder-svg").length, 20);
    } finally {
        Date.now = originalDateNow;
    }

    // Empty Grid view renders clean empty note.
    renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode: "grid", visibleRows: [] }));
    assert.ok(refs.contentHost.querySelector(".sf-grid-view .sf-empty-state") || refs.contentHost.querySelector(".sf-empty-state"));
});

test("renderPane falls back to List view for legacy columns viewMode and resets body scrollTop on navigation", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const fileEntry = createEntry({ name: "notes.txt", path: "/home/stefan/notes.txt", sizeBytes: 512 });
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            selectedEntries: [fileEntry],
            selectedIds: new Set([fileEntry.path]),
            viewMode: /** @type {any} */ ("columns"),
            visibleRows: [{ depth: 0, entry: fileEntry, expanded: false }],
        })
    );
    assert.ok(refs.contentHost.querySelector(".sf-list-view"), "legacy columns viewMode must fall back to List view");
    assert.equal(refs.contentHost.querySelector(".sf-columns-view") === null, true);
    assert.equal(refs.body.classList.contains("sf-pane-body-columns"), false);

    refs.body.scrollTop = 88;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan/Documents", title: "Documents" },
            viewMode: "list",
            visibleRows: [],
        })
    );
    assert.equal(refs.body.scrollTop, 0);
});

test("renderPane defers breadcrumbs scrollWidth read until after content DOM writes finish", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    let scrollWidthReadCount = 0;
    let contentPopulatedWhenRead = false;
    Object.defineProperty(refs.breadcrumbs, "scrollWidth", {
        configurable: true,
        get() {
            scrollWidthReadCount += 1;
            contentPopulatedWhenRead = refs.contentHost.children.length > 0;
            return 360;
        },
    });

    renderPane(documentObject, UI_KIT, refs, createPaneModel());
    assert.equal(scrollWidthReadCount, 1, "scrollWidth should be read once at end of renderPane");
    assert.equal(
        contentPopulatedWhenRead,
        true,
        "breadcrumbs scrollWidth must not be read before contentHost DOM writes finish"
    );
    assert.equal(refs.breadcrumbs.scrollLeft, 360);

    // Address editing mode skips breadcrumb rebuild and scrollWidth read.
    scrollWidthReadCount = 0;
    renderPane(documentObject, UI_KIT, refs, createPaneModel({ editingAddress: true }));
    assert.equal(scrollWidthReadCount, 0);
    assert.equal(refs.breadcrumbs.hidden, true);
    assert.equal(refs.addressInput.hidden, false);
});

test("syncPaneSelectionDom and scrollPaneCursorIntoView use WeakMap index in O(delta)/O(1) with fallback", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const entries = [];
    for (let index = 0; index < 8; index += 1) {
        entries.push(createEntry({ name: `item-${index}.txt`, path: `/home/stefan/item-${index}.txt`, sizeBytes: 64 }));
    }
    const visibleRows = entries.map((entry) => ({ depth: 0, entry, expanded: false }));

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            cursorId: entries[0].path,
            cutPaths: new Set([entries[1].path]),
            selectedEntries: [entries[0]],
            selectedIds: new Set([entries[0].path]),
            viewMode: "list",
            visibleRows,
        })
    );

    const node0 = refs.contentHost.querySelector(`[data-sf-entry-path="${entries[0].path}"]`);
    const node1 = refs.contentHost.querySelector(`[data-sf-entry-path="${entries[1].path}"]`);
    const node3 = refs.contentHost.querySelector(`[data-sf-entry-path="${entries[3].path}"]`);
    const node4 = refs.contentHost.querySelector(`[data-sf-entry-path="${entries[4].path}"]`);
    assert.ok(node0 && node1 && node3 && node4);

    let queryAllCalls = 0;
    const originalQueryAll = refs.contentHost.querySelectorAll.bind(refs.contentHost);
    refs.contentHost.querySelectorAll = (selector) => {
        queryAllCalls += 1;
        return originalQueryAll(selector);
    };

    // Incremental selection, cursor, and cut update must NOT scan via querySelectorAll.
    syncPaneSelectionDom(refs, {
        cursorId: entries[4].path,
        cutPaths: new Set([entries[3].path]),
        selectedIds: new Set([entries[3].path, entries[4].path]),
    });
    assert.equal(queryAllCalls, 0, "indexed syncPaneSelectionDom must avoid O(N) querySelectorAll scans");
    assert.equal(node0.classList.contains("sf-item-selected"), false);
    assert.equal(node0.getAttribute("aria-selected"), "false");
    assert.equal(node0.classList.contains("sf-item-cursor"), false);
    assert.equal(node1.classList.contains("sf-item-cut"), false);
    assert.equal(node3.classList.contains("sf-item-selected"), true);
    assert.equal(node3.getAttribute("aria-selected"), "true");
    assert.equal(node3.classList.contains("sf-item-cut"), true);
    assert.equal(node4.classList.contains("sf-item-selected"), true);
    assert.equal(node4.classList.contains("sf-item-cursor"), true);

    // scrollPaneCursorIntoView uses O(1) index without scanning via querySelectorAll.
    let scrolledOpts = null;
    node4.scrollIntoView = (opts) => {
        scrolledOpts = opts;
    };
    scrollPaneCursorIntoView(refs, entries[4].path);
    assert.equal(queryAllCalls, 0, "indexed scrollPaneCursorIntoView must avoid querySelectorAll");
    assert.deepEqual(scrolledOpts, { block: "nearest", inline: "nearest" });
    scrollPaneCursorIntoView(null, entries[4].path);
    scrollPaneCursorIntoView(refs, null);

    // Fallback path when contentHost is populated externally (bypassing renderPane).
    const externalRow = documentObject.createElement("div");
    externalRow.setAttribute("data-sf-entry-path", "/external/a.txt");
    let externalScrolled = false;
    externalRow.scrollIntoView = () => {
        externalScrolled = true;
    };
    refs.contentHost.replaceChildren(externalRow);
    queryAllCalls = 0;
    syncPaneSelectionDom(refs, {
        cursorId: "/external/a.txt",
        cutPaths: new Set(["/external/a.txt"]),
        selectedIds: new Set(["/external/a.txt"]),
    });
    assert.equal(queryAllCalls, 1, "unindexed contentHost must fall back to querySelectorAll");
    assert.equal(externalRow.classList.contains("sf-item-selected"), true);
    assert.equal(externalRow.classList.contains("sf-item-cursor"), true);
    assert.equal(externalRow.classList.contains("sf-item-cut"), true);
    assert.equal(externalRow.getAttribute("aria-selected"), "true");

    scrollPaneCursorIntoView(refs, "/external/missing.txt");
    assert.equal(externalScrolled, false);
    scrollPaneCursorIntoView(refs, "/external/a.txt");
    assert.equal(externalScrolled, true, "unindexed scrollPaneCursorIntoView must fall back to querySelectorAll");
});

test("pane view renders breadcrumbs safely and keeps XSS payloads inert across views", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "right");
    documentObject.body.appendChild(refs.root);

    const xssFolder = createEntry({
        isDir: true,
        name: "<img src=x onerror=alert(1)>",
        path: "/home/stefan/<img src=x onerror=alert(1)>",
    });
    const xssFile = createEntry({
        name: "<svg onload=alert(2)>.png",
        path: "/home/stefan/<img src=x onerror=alert(1)>/<svg onload=alert(2)>.png",
        sizeBytes: 320,
    });

    for (const viewMode of /** @type {Array<"grid" | "list">} */ (["list", "grid"])) {
        renderPane(
            documentObject,
            UI_KIT,
            refs,
            createPaneModel({
                location: {
                    kind: "directory",
                    path: "/home/stefan/<img src=x onerror=alert(1)>",
                    title: "<img src=x onerror=alert(1)>",
                },
                paneId: "right",
                selectedEntries: [xssFile],
                selectedIds: new Set([xssFile.path]),
                viewMode,
                visibleRows: [
                    { depth: 0, entry: xssFolder, expanded: false },
                    { depth: 0, entry: xssFile, expanded: false },
                ],
            })
        );
        assertNoInjectedMarkup(refs.root);
        assert.ok(refs.breadcrumbs.textContent.includes("<img src=x onerror=alert(1)>"));
        assert.ok(refs.contentHost.textContent.includes("<svg onload=alert(2)>.png"));
    }
});

test("UI micro-helpers cache style scopes per host UI instance and resolve pane scroll containers in O(1)", () => {
    assert.equal(Object.isFrozen(EMPTY_STRING_SET), true, "EMPTY_STRING_SET must stay frozen");
    assert.equal(EMPTY_STRING_SET.size, 0);

    let scopeCalls = 0;
    const fakeUi = {
        theme: {
            createStyleScope(prefix) {
                scopeCalls += 1;
                return { className: (name) => `${prefix}-${name}`, prefix };
            },
        },
    };
    const firstScope = getExplorerStyleScope(fakeUi);
    const secondScope = getExplorerStyleScope(fakeUi);
    assert.equal(firstScope, secondScope, "style scope must be WeakMap-cached per ui instance");
    assert.equal(scopeCalls, 1, "createStyleScope must execute only once per ui instance");
    assert.equal(getExplorerStyleScope(UI_KIT), getExplorerStyleScope(UI_KIT));

    const documentObject = new MockDocument();
    const host = documentObject.createElement("div");
    assert.equal(getFirstElementChild(host) === null, true);
    const child = documentObject.createElement("span");
    host.appendChild(child);
    assert.equal(getFirstElementChild(host) === child, true);
    assert.equal(resolveEventElement(child) === child, true);
    assert.equal(resolveEventElement({ nodeType: 3, parentNode: child }) === child, true);
    assert.equal(resolveEventElement(null) === null, true);

    assert.equal(isPointInPositiveRect({ bottom: 20, height: 10, left: 5, right: 15, top: 10, width: 10 }, 10, 15), true);
    assert.equal(isPointInPositiveRect({ bottom: 10, height: 0, left: 5, right: 15, top: 10, width: 10 }, 10, 10), false);
    assert.equal(isPointInPositiveRect(null, 0, 0), false);

    // getPaneScrollContainer always resolves refs.body in O(1) without calling querySelector.
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    const entry = createEntry({ name: "doc.txt", path: "/home/stefan/doc.txt" });
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ viewMode: "list", visibleRows: [{ depth: 0, entry, expanded: false }] })
    );
    let queryCalls = 0;
    const originalQuery = refs.contentHost.querySelector.bind(refs.contentHost);
    refs.contentHost.querySelector = (selector) => {
        queryCalls += 1;
        return originalQuery(selector);
    };
    assert.equal(getPaneScrollContainer(refs), refs.body, "list mode resolves refs.body in O(1)");
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ viewMode: "grid", visibleRows: [{ depth: 0, entry, expanded: false }] })
    );
    assert.equal(getPaneScrollContainer(refs), refs.body, "grid mode resolves refs.body in O(1)");
    assert.equal(queryCalls, 0, "getPaneScrollContainer must never call querySelector");
});

test("renderLeftSidebar groups HOME, PINNED, DEVICES, and VIEWS with cache preservation and DOM-tamper invalidation", () => {
    const documentObject = new MockDocument();
    const sidebarRefs = buildLeftPanelDom(documentObject, UI_KIT);
    documentObject.body.appendChild(sidebarRefs.root);

    const homePlaces = [
        { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
        { icon: "documents", id: "docs", kind: "user_dir", label: "Documents", path: "/home/stefan/Documents" },
    ];
    const pinnedPlaces = [
        { icon: "pin", id: "pin-work", kind: "pinned", label: "Work", path: "/home/stefan/Work" },
    ];
    const devicePlaces = [
        { icon: "hard-drive", id: "dev-root", kind: "drive", label: "System", path: "/" },
        { icon: "hard-drive", id: "dev-usb", kind: "mount", label: "Backup", path: "/mnt/backup" },
    ];

    // Without pinned items or devices: PINNED shows empty drop hint and DEVICES stays hidden.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan", title: "Home" },
        mode: "system",
        places: homePlaces,
    });
    assert.equal(sidebarRefs.placesList.children.length, 2);
    assert.equal(sidebarRefs.placesList.querySelector("[data-sf-pinned-path]") === null, true);
    assert.equal(sidebarRefs.pinnedList.children.length, 1);
    const emptyHintNode = sidebarRefs.pinnedList.querySelector(".sf-sidebar-pin-hint");
    assert.ok(emptyHintNode, "empty PINNED section must show drop hint");
    assert.equal(emptyHintNode.getAttribute("data-sf-drop-pin-zone"), "true");
    assert.equal(emptyHintNode.textContent, "Drop a folder here to pin");
    assert.equal(sidebarRefs.devicesHeading.hidden, true, "DEVICES heading must be hidden when empty");
    assert.equal(sidebarRefs.devicesList.hidden, true, "DEVICES list must be hidden when empty");
    assert.equal(sidebarRefs.devicesList.children.length, 0);
    assert.equal(sidebarRefs.viewsList.children.length, 2);

    // Unchanged render preserves empty PINNED drop hint node identity.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan", title: "Home" },
        mode: "system",
        places: homePlaces,
    });
    assert.ok(
        sidebarRefs.pinnedList.querySelector(".sf-sidebar-pin-hint") === emptyHintNode,
        "unchanged render must preserve empty PINNED hint node"
    );

    // Tampering empty PINNED hint with a foreign <span> forces rebuild.
    sidebarRefs.pinnedList.replaceChildren(documentObject.createElement("span"));
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan", title: "Home" },
        mode: "system",
        places: homePlaces,
    });
    assert.ok(sidebarRefs.pinnedList.querySelector(".sf-sidebar-pin-hint"), "tampered empty PINNED list must rebuild");

    // Populate all 4 sections: HOME, PINNED, DEVICES (drive + mount), and VIEWS.
    const allPlaces = [...homePlaces, ...pinnedPlaces, ...devicePlaces];
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.placesList.children.length, 2);
    assert.equal(sidebarRefs.pinnedList.querySelector(".sf-sidebar-pin-hint") === null, true);
    const pinnedButton = sidebarRefs.pinnedList.querySelector('[data-sf-pinned-path="/home/stefan/Work"]');
    assert.ok(pinnedButton, "PINNED section must render button with data-sf-pinned-path");
    assert.equal(pinnedButton.getAttribute("data-sf-place-path"), "/home/stefan/Work");
    assert.equal(sidebarRefs.devicesHeading.hidden, false, "DEVICES heading must be visible for drive/mount places");
    assert.equal(sidebarRefs.devicesList.hidden, false, "DEVICES list must be visible for drive/mount places");
    assert.equal(sidebarRefs.devicesList.children.length, 2);
    const backupDeviceButton = sidebarRefs.devicesList.querySelector('[data-sf-place-path="/mnt/backup"]');
    assert.ok(backupDeviceButton);
    assert.equal(backupDeviceButton.getAttribute("data-sf-pinned-path"), null);
    assert.equal(backupDeviceButton.classList.contains("sf-sidebar-item-active"), true);

    const homeFirst = sidebarRefs.placesList.children[0];
    const pinnedFirst = sidebarRefs.pinnedList.children[0];
    const deviceFirst = sidebarRefs.devicesList.children[0];
    const viewsFirst = sidebarRefs.viewsList.children[0];

    // Identical re-render preserves DOM node identity across all 4 sections.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.ok(sidebarRefs.placesList.children[0] === homeFirst, "HOME node must stay cached");
    assert.ok(sidebarRefs.pinnedList.children[0] === pinnedFirst, "PINNED node must stay cached");
    assert.ok(sidebarRefs.devicesList.children[0] === deviceFirst, "DEVICES node must stay cached");
    assert.ok(sidebarRefs.viewsList.children[0] === viewsFirst, "VIEWS node must stay cached");

    // Tampering HOME section with same child count invalidates cache and rebuilds.
    sidebarRefs.placesList.replaceChildren(
        documentObject.createElement("span"),
        documentObject.createElement("span")
    );
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.placesList.children[0].tagName, "BUTTON", "tampered HOME list must rebuild");

    // Tampering PINNED section with same child count invalidates cache and rebuilds.
    sidebarRefs.pinnedList.replaceChildren(documentObject.createElement("span"));
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.pinnedList.children[0].tagName, "BUTTON", "tampered PINNED list must rebuild");

    // Tampering DEVICES list with same child count invalidates cache and rebuilds.
    sidebarRefs.devicesList.replaceChildren(
        documentObject.createElement("span"),
        documentObject.createElement("span")
    );
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.devicesList.children[0].tagName, "BUTTON", "tampered DEVICES list must rebuild");

    // Tampering DEVICES visibility flags invalidates cache and restores visibility.
    sidebarRefs.devicesHeading.hidden = true;
    sidebarRefs.devicesList.hidden = true;
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.devicesHeading.hidden, false, "tampered DEVICES heading.hidden must restore");
    assert.equal(sidebarRefs.devicesList.hidden, false, "tampered DEVICES list.hidden must restore");

    // Tampering VIEWS list with same child count invalidates cache and rebuilds.
    sidebarRefs.viewsList.replaceChildren(
        documentObject.createElement("span"),
        documentObject.createElement("span")
    );
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/mnt/backup", title: "Backup" },
        mode: "system",
        places: allPlaces,
    });
    assert.equal(sidebarRefs.viewsList.children[0].tagName, "BUTTON", "tampered VIEWS list must rebuild");
});

test("sort popover renders direction toggle and settings card syncs restoreSessionToggle", () => {
    const documentObject = new MockDocument();
    const popoverHost = documentObject.createElement("div");
    let directionToggleCount = 0;

    // Default direction follows sortBy when sortDirection is omitted (newest -> desc).
    renderSortPopoverContent(documentObject, UI_KIT, popoverHost, {
        foldersFirst: true,
        onSelectSort: () => {},
        onToggleFoldersFirst: () => {},
        onToggleSortDirection: () => {
            directionToggleCount += 1;
        },
        sortBy: "newest",
    });
    const descendingButton = popoverHost.querySelector("[data-sf-sort-direction]");
    assert.ok(descendingButton, "sort popover must render direction toggle button");
    assert.equal(descendingButton.getAttribute("data-sf-sort-direction"), "desc");
    assert.equal(descendingButton.getAttribute("aria-label"), "Sort order: Descending");
    assert.equal(descendingButton.textContent, "Direction: Descending");
    assert.equal(descendingButton.querySelector("polyline")?.getAttribute("points"), CHEVRON_DOWN_POINTS);
    descendingButton.click();
    assert.equal(directionToggleCount, 1, "clicking direction toggle must invoke onToggleSortDirection");

    // Explicit ascending direction renders Ascending label and chevron-up icon.
    renderSortPopoverContent(documentObject, UI_KIT, popoverHost, {
        foldersFirst: false,
        onSelectSort: () => {},
        onToggleFoldersFirst: () => {},
        onToggleSortDirection: () => {
            directionToggleCount += 1;
        },
        sortBy: "size",
        sortDirection: "asc",
    });
    const ascendingButton = popoverHost.querySelector("[data-sf-sort-direction]");
    assert.equal(ascendingButton?.getAttribute("data-sf-sort-direction"), "asc");
    assert.equal(ascendingButton?.getAttribute("aria-label"), "Sort order: Ascending");
    assert.equal(ascendingButton?.textContent, "Direction: Ascending");
    assert.equal(ascendingButton?.querySelector("polyline")?.getAttribute("points"), CHEVRON_UP_POINTS);
    ascendingButton?.click();
    assert.equal(directionToggleCount, 2);

    // Settings card restoreSessionToggle exposes role="switch", data marker, and syncs from config.restoreSession.
    const settingsRefs = buildSettingsDom(documentObject, UI_KIT);
    assert.equal(settingsRefs.restoreSessionToggle.button.getAttribute("data-sf-settings-restore-session"), "true");
    assert.equal(settingsRefs.restoreSessionToggle.button.getAttribute("role"), "switch");

    renderSettingsState(settingsRefs, {
        capabilities: createCapabilities(),
        config: {
            foldersFirst: true,
            hiddenPlaces: [],
            pinnedPaths: [],
            restoreSession: true,
            showHidden: false,
            sortBy: "name",
            startSplit: false,
            viewMode: "list",
        },
    });
    assert.equal(settingsRefs.restoreSessionToggle.isChecked(), true);
    assert.equal(settingsRefs.restoreSessionToggle.button.getAttribute("aria-checked"), "true");

    renderSettingsState(settingsRefs, {
        capabilities: createCapabilities(),
        config: {
            foldersFirst: true,
            hiddenPlaces: [],
            pinnedPaths: [],
            restoreSession: false,
            showHidden: false,
            sortBy: "name",
            startSplit: false,
            viewMode: "list",
        },
    });
    assert.equal(settingsRefs.restoreSessionToggle.isChecked(), false);
    assert.equal(settingsRefs.restoreSessionToggle.button.getAttribute("aria-checked"), "false");
});

test("list view renders clickable sortable column headers with aria-sort, active styling, and chevron icons", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "right");
    documentObject.body.appendChild(refs.root);

    const cases = [
        {
            activeColumn: "name",
            expectedAriaSort: "ascending",
            expectedChevron: CHEVRON_UP_POINTS,
            sortBy: "name",
            sortDirection: "asc",
        },
        {
            activeColumn: "name",
            expectedAriaSort: "descending",
            expectedChevron: CHEVRON_DOWN_POINTS,
            sortBy: "name",
            sortDirection: "desc",
        },
        {
            activeColumn: "size",
            expectedAriaSort: "descending",
            expectedChevron: CHEVRON_DOWN_POINTS,
            sortBy: "size",
            sortDirection: undefined,
        },
        {
            activeColumn: "size",
            expectedAriaSort: "ascending",
            expectedChevron: CHEVRON_UP_POINTS,
            sortBy: "size",
            sortDirection: "asc",
        },
        {
            activeColumn: "modified",
            expectedAriaSort: "descending",
            expectedChevron: CHEVRON_DOWN_POINTS,
            sortBy: "newest",
            sortDirection: undefined,
        },
        {
            activeColumn: "modified",
            expectedAriaSort: "ascending",
            expectedChevron: CHEVRON_UP_POINTS,
            sortBy: "oldest",
            sortDirection: undefined,
        },
        {
            activeColumn: null,
            expectedAriaSort: "none",
            expectedChevron: null,
            sortBy: "kind",
            sortDirection: "asc",
        },
    ];

    for (const sortCase of cases) {
        assertListHeaderSortCase(documentObject, refs, sortCase);
    }

    renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode: "grid" }));
    assert.equal(refs.contentHost.querySelector(".sf-list-header") === null, true, "grid mode must omit list header");
});

test("search and Recents render relative subpaths and safe-DOM <mark> highlighting across List and Grid", () => {
    const documentObject = new MockDocument();
    for (const viewMode of /** @type {Array<"grid" | "list">} */ (["list", "grid"])) {
        assertSearchHighlightAndSubpathForMode(documentObject, viewMode);
    }
});

test("entry state indicators render hidden class and symlink, executable (files only), and readonly flags across views", () => {
    const documentObject = new MockDocument();
    for (const viewMode of /** @type {Array<"grid" | "list">} */ (["list", "grid"])) {
        assertEntryStateIndicatorsForMode(documentObject, viewMode);
    }
});

test("windowed virtualization bounds DOM nodes, updates spacers, preserves liveSelection, scrolls cursor, and disposes cleanly", () => {
    const documentObject = new MockDocument();
    for (const viewMode of /** @type {Array<"grid" | "list">} */ (["list", "grid"])) {
        assertVirtualizationForMode(documentObject, viewMode);
    }
});

test("renderDetailsInspector caches empty and multi-selection DOM across identical re-renders and rebuilds on change or tamper", () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);
    const capabilities = createCapabilities();

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [],
    });
    const emptyRoot = container.children[0];
    assert.ok(emptyRoot?.classList.contains("sf-inspector-empty"));

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [],
    });
    assert.equal(container.children[0] === emptyRoot, true, "identical empty inspector render must preserve DOM node identity");

    container.replaceChildren(documentObject.createElement("span"));
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [],
    });
    assert.ok(
        container.children[0] !== emptyRoot && container.querySelector(".sf-inspector-empty"),
        "tampered empty inspector container must rebuild cleanly"
    );

    const fileA = createEntry({ name: "a.txt", path: "/home/stefan/a.txt", sizeBytes: 512 });
    const fileB = createEntry({ name: "b.txt", path: "/home/stefan/b.txt", sizeBytes: 1024 });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [fileA, fileB],
    });
    const multiTitle = container.querySelector(".sf-inspector-title");
    const multiSubtitle = container.querySelector(".sf-inspector-subtitle");
    assert.ok(multiTitle && multiSubtitle);

    // Simulated marquee pointermove with identical count and total bytes preserves exact DOM nodes.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [{ ...fileA }, { ...fileB }],
    });
    assert.equal(
        container.querySelector(".sf-inspector-title") === multiTitle,
        true,
        "identical multi-selection re-render must preserve title DOM identity"
    );
    assert.equal(
        container.querySelector(".sf-inspector-subtitle") === multiSubtitle,
        true,
        "identical multi-selection re-render must preserve subtitle DOM identity"
    );

    // Changing byte total forces rebuild.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [fileA, { ...fileB, sizeBytes: 2048 }],
    });
    const updatedTitle = container.querySelector(".sf-inspector-title");
    assert.ok(updatedTitle && updatedTitle !== multiTitle, "byte total change must rebuild multi-selection DOM");
    assert.equal(container.querySelector(".sf-inspector-subtitle")?.textContent, "0 folders · 2 files · 2.5 KB");

    // Changing count forces rebuild.
    const folderC = createEntry({ isDir: true, name: "dir-c", path: "/home/stefan/dir-c" });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [fileA, fileB, folderC],
    });
    assert.equal(container.querySelector(".sf-inspector-title")?.textContent, "3 items selected");
    assert.equal(container.querySelector(".sf-inspector-subtitle")?.textContent, "1 folders · 2 files · 1.5 KB");

    // Tampering multi-selection container with same child count invalidates cache and rebuilds.
    container.replaceChildren(documentObject.createElement("span"), documentObject.createElement("span"));
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [],
        selectedEntries: [fileA, fileB, folderC],
    });
    assert.equal(
        container.querySelector(".sf-inspector-title")?.textContent,
        "3 items selected",
        "tampered multi-selection container must rebuild cleanly"
    );
});

test("virtualized spacers subtract exact CSS row gap across List and Grid and dispose on external replaceChildren", () => {
    const documentObject = new MockDocument();
    const totalCount = VIRTUALIZE_THRESHOLD + 200;
    const rows = createVirtualRows(totalCount);

    const modeSpecs = [
        { gapPx: 1, scrollTop: 32 + 120 * 31, viewMode: /** @type {"list"} */ ("list") },
        { gapPx: 18, scrollTop: 18 + 30 * 192, viewMode: /** @type {"grid"} */ ("grid") },
    ];

    for (const { gapPx, scrollTop, viewMode } of modeSpecs) {
        const refs = buildPaneDom(documentObject, UI_KIT, "left");
        documentObject.body.appendChild(refs.root);
        refs.body.clientWidth = 680;
        refs.body.clientHeight = 400;

        renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode, visibleRows: rows }));
        const scrollContainer = refs.body;
        assert.ok(scrollContainer);
        scrollContainer.scrollTop = scrollTop;
        scrollContainer.dispatchEvent({ type: "scroll" });

        const columnsPerRow = viewMode === "grid" ? computeGridColumnCount(680) : 1;
        const expectedWindow = computeVirtualWindow({
            columnsPerRow,
            overscanRows: VIRTUALIZE_OVERSCAN_ROWS,
            scrollTop,
            totalCount,
            viewMode,
            viewportHeight: 400,
        });
        assert.ok(expectedWindow.topSpacerPx > 0 && expectedWindow.bottomSpacerPx > 0);
        assert.equal(
            readSpacerHeightPx(refs.contentHost, "data-sf-virtual-top"),
            expectedWindow.topSpacerPx - gapPx,
            `${viewMode} top spacer must subtract ${gapPx}px CSS row gap`
        );
        assert.equal(
            readSpacerHeightPx(refs.contentHost, "data-sf-virtual-bottom"),
            expectedWindow.bottomSpacerPx - gapPx,
            `${viewMode} bottom spacer must subtract ${gapPx}px CSS row gap`
        );
        disposePaneVirtualizer(refs.contentHost);
    }

    // External contentHost.replaceChildren() disposes active virtualizer on the next scroll without clobbering DOM.
    const externalRefs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(externalRefs.root);
    externalRefs.body.clientWidth = 680;
    externalRefs.body.clientHeight = 400;
    renderPane(documentObject, UI_KIT, externalRefs, createPaneModel({ viewMode: "list", visibleRows: rows }));
    assert.equal(externalRefs.body.listeners.get("scroll")?.size ?? 0, 1);

    const foreignRoot = documentObject.createElement("section");
    externalRefs.contentHost.replaceChildren(foreignRoot);
    externalRefs.body.scrollTop = 4000;
    externalRefs.body.dispatchEvent({ type: "scroll" });
    assert.equal(
        externalRefs.body.listeners.get("scroll")?.size ?? 0,
        0,
        "external replaceChildren must dispose orphaned virtualizer on next scroll"
    );
    assert.equal(
        externalRefs.contentHost.children[0] === foreignRoot,
        true,
        "orphaned virtualizer must not overwrite externally replaced contentHost"
    );
});

test("scrollPaneCursorIntoView clears List 32px sticky header for overscan rows and Ctrl+A syncs 400 virtualized items", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);
    refs.body.clientWidth = 680;
    refs.body.clientHeight = 400;

    const rows = createVirtualRows(400);
    renderPane(documentObject, UI_KIT, refs, createPaneModel({ viewMode: "list", visibleRows: rows }));

    // Scroll so row 20 sits near the top and overscan row 18 is mounted behind the 32px sticky header.
    refs.body.scrollTop = LIST_HEADER_HEIGHT_PX + 20 * LIST_ROW_HEIGHT_PX;
    refs.body.dispatchEvent({ type: "scroll" });
    assert.ok(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[18].entry.path}"]`),
        "row 18 must be mounted in top overscan window"
    );

    scrollPaneCursorIntoView(refs, rows[18].entry.path);
    assert.equal(
        refs.body.scrollTop,
        18 * LIST_ROW_HEIGHT_PX,
        "scrollPaneCursorIntoView must scroll overscan row 18 cleanly below the 32px List sticky header"
    );

    // Ctrl+A selects all 400 virtualized items via O(mounted) fast path with zero querySelectorAll scans.
    let queryAllCalls = 0;
    const originalQueryAll = refs.contentHost.querySelectorAll.bind(refs.contentHost);
    refs.contentHost.querySelectorAll = (selector) => {
        queryAllCalls += 1;
        return originalQueryAll(selector);
    };
    const allIds = new Set(rows.map((row) => row.entry.path));
    syncPaneSelectionDom(refs, {
        cursorId: rows[18].entry.path,
        cutPaths: new Set(),
        selectedIds: allIds,
    });
    assert.equal(queryAllCalls, 0, "Ctrl+A virtualized syncPaneSelectionDom must not call querySelectorAll");
    const mountedSelected = originalQueryAll("[data-sf-entry-path]");
    assert.ok(mountedSelected.length > 0 && mountedSelected.length < 400);
    assert.equal(
        mountedSelected.every(
            (node) => node.classList.contains("sf-item-selected") && node.getAttribute("aria-selected") === "true"
        ),
        true,
        "every mounted row must reflect Ctrl+A selection"
    );

    // Scrolling deep into the list mounts newly visible rows already selected via liveSelection.
    refs.body.scrollTop = LIST_HEADER_HEIGHT_PX + 320 * LIST_ROW_HEIGHT_PX;
    refs.body.dispatchEvent({ type: "scroll" });
    const deepNode = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[320].entry.path}"]`);
    assert.ok(deepNode?.classList.contains("sf-item-selected"), "scrolled virtualized row must retain Ctrl+A selection");

    // Clearing selection removes class from all currently mounted rows cleanly.
    syncPaneSelectionDom(refs, {
        cursorId: null,
        cutPaths: new Set(),
        selectedIds: new Set(),
    });
    assert.equal(
        originalQueryAll("[data-sf-entry-path]").every(
            (node) => !node.classList.contains("sf-item-selected") && node.getAttribute("aria-selected") === "false"
        ),
        true
    );
    disposePaneVirtualizer(refs.contentHost);
});

test("buildGridTile omits leading dot when childCount is null", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);
    refs.body.clientWidth = 680;
    refs.body.clientHeight = 400;

    // Grid tile metadata formatting when directory childCount is null omits leading middle-dot separator.
    const unknownCountDir = createEntry({
        childCount: null,
        isDir: true,
        modifiedAtMs: 1796551000000,
        name: "remote-dir",
        path: "/home/stefan/remote-dir",
    });
    const noMetaDir = createEntry({
        childCount: null,
        isDir: true,
        modifiedAtMs: null,
        name: "empty-meta-dir",
        path: "/home/stefan/empty-meta-dir",
    });
    const countedDir = createEntry({
        childCount: 4,
        isDir: true,
        modifiedAtMs: 1796551000000,
        name: "counted-dir",
        path: "/home/stefan/counted-dir",
    });
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            viewMode: "grid",
            visibleRows: [
                { depth: 0, entry: unknownCountDir, expanded: false },
                { depth: 0, entry: noMetaDir, expanded: false },
                { depth: 0, entry: countedDir, expanded: false },
            ],
        })
    );
    const unknownMeta = refs.contentHost
        .querySelector(`[data-sf-entry-path="${unknownCountDir.path}"]`)
        ?.querySelector(".sf-grid-meta")?.textContent;
    assert.ok(unknownMeta && unknownMeta.length > 0, "null-childCount directory with timestamp must still show date");
    assert.equal(unknownMeta.includes("·"), false, "null-childCount directory must omit leading middle dot");
    assert.equal(
        refs.contentHost
            .querySelector(`[data-sf-entry-path="${noMetaDir.path}"]`)
            ?.querySelector(".sf-grid-meta")?.textContent,
        ""
    );
    assert.ok(
        refs.contentHost
            .querySelector(`[data-sf-entry-path="${countedDir.path}"]`)
            ?.querySelector(".sf-grid-meta")
            ?.textContent.startsWith("4 items · ")
    );
});

test("List and Grid views render central thumbnails for eligible files and clean SVG fallbacks otherwise", async () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);

    const requests = [];
    const released = [];
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    requests.push({
                        path: options.target.path,
                        preserveAnimation: options.preserveAnimation,
                        size: options.size,
                    });
                    if (options.target.path.endsWith("broken.pdf")) {
                        const err = new Error("Backend failed");
                        err.code = "thumbnail_os_backend_failed";
                        throw err;
                    }
                    if (options.target.path.endsWith("track.mp3")) {
                        return { animated: false, mimeType: "audio/mpeg", status: "unsupported" };
                    }
                    const url = `blob:null/view-${requests.length}`;
                    return {
                        animated: options.target.path.endsWith(".gif"),
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${requests.length}"`,
                        height: 128,
                        providerId: "os:linux:glycin",
                        release() {
                            released.push(url);
                        },
                        sourceHeight: 400,
                        sourceWidth: 600,
                        status: "ready",
                        url,
                        width: 192,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
    });

    const entries = [
        createEntry({ isDir: true, name: "Photos", path: "/home/stefan/Photos" }),
        createEntry({ extension: "txt", name: "notes.txt", path: "/home/stefan/notes.txt", sizeBytes: 120 }),
        createEntry({ extension: "gif", name: "anim.gif", path: "/home/stefan/anim.gif", sizeBytes: 2048 }),
        createEntry({ extension: "pdf", name: "broken.pdf", path: "/home/stefan/broken.pdf", sizeBytes: 4096 }),
        createEntry({ extension: "mp3", name: "track.mp3", path: "/home/stefan/track.mp3", sizeBytes: 8192 }),
        createEntry({ extension: "png", isSymlink: true, name: "link.png", path: "/home/stefan/link.png", sizeBytes: 1024 }),
    ];

    // 1. List view requests static sm thumbnails strictly for eligible files (not folder, txt, symlink).
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ entries, thumbnailService, viewMode: "list" })
    );
    await new Promise((resolve) => setTimeout(resolve, 15));

    const gifRow = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/anim.gif"]');
    const txtRow = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/notes.txt"]');
    const folderRow = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/Photos"]');
    const symlinkRow = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/link.png"]');
    const gifImg = gifRow?.querySelector(".sf-row-thumb-img");
    assert.equal(gifImg?.tagName, "IMG");
    assert.ok(gifImg?.src.startsWith("blob:null/view-"));
    assert.equal(gifImg?.hidden, false);
    assert.equal(txtRow?.querySelector("img") === null, true, "text file must not mount row thumbnail");
    assert.equal(folderRow?.querySelector("img") === null, true, "folder must not mount row thumbnail");
    assert.equal(symlinkRow?.querySelector("img") === null, true, "symlink must not mount row thumbnail");
    assert.equal(
        requests.every((req) => req.size === "sm" && req.preserveAnimation === false),
        true,
        "List rows must request static sm thumbnails"
    );

    // 2. Grid view requests md thumbnails with preserveAnimation: true, shows ANIM and strict error badges.
    requests.length = 0;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ entries, thumbnailService, viewMode: "grid" })
    );
    await new Promise((resolve) => setTimeout(resolve, 15));

    const gifTile = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/anim.gif"]');
    const pdfTile = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/broken.pdf"]');
    const mp3Tile = refs.contentHost.querySelector('[data-sf-entry-path="/home/stefan/track.mp3"]');
    const gifTileImg = gifTile?.querySelector(".sf-grid-thumb-img");
    const pdfTileImg = pdfTile?.querySelector(".sf-grid-thumb-img");
    assert.equal(gifTileImg?.tagName, "IMG");
    assert.ok(gifTileImg?.src.startsWith("blob:null/view-"));
    assert.ok(gifTile?.querySelector('[data-sf-thumb-animated-badge="true"]'), "animated Grid tile must display ANIM badge");
    assert.equal(
        pdfTile?.querySelector('[data-sf-thumb-error-badge="thumbnail_os_backend_failed"]')?.textContent,
        "!",
        "operational Grid error must show diagnostic error badge without raw-byte fallback"
    );
    assert.equal(pdfTileImg?.hidden, true);
    assert.equal(mp3Tile?.querySelector("[data-sf-thumb-error-badge]") === null, true, "unsupported file must not show error badge");
    assert.equal(
        requests.every((req) => req.size === "md" && req.preserveAnimation === true),
        true,
        "Grid tiles must request md thumbnails with preserveAnimation: true"
    );

    // Trimming memory clears Grid ANIM and diagnostic error badges; restoreTrimmed brings them back.
    thumbnailService.trimMemory();
    assert.equal(gifTile?.querySelector("[data-sf-thumb-animated-badge]") === null, true, "trimMemory must clear ANIM badge");
    assert.equal(pdfTile?.querySelector("[data-sf-thumb-error-badge]") === null, true, "trimMemory must clear error badge");
    thumbnailService.restoreTrimmed();
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(gifTile?.querySelector('[data-sf-thumb-animated-badge="true"]'), "restoreTrimmed must restore ANIM badge");
    assert.equal(pdfTile?.querySelector('[data-sf-thumb-error-badge="thumbnail_os_backend_failed"]')?.textContent, "!");

    // 3. Right Details Inspector renders lg animated thumbnail + Tier B preview while filtering duplicate chips.
    requests.length = 0;
    const inspectorHost = documentObject.createElement("div");
    documentObject.body.appendChild(inspectorHost);
    const samplePreview = {
        animated: true,
        coverRelativePath: null,
        excerptLines: [],
        fileName: "anim.gif",
        height: 400,
        kind: "image",
        metadata: [
            { key: "extension", label: "Extension", value: ".GIF" },
            { key: "size", label: "Size", value: "2.0 KiB" },
            { key: "dimensions", label: "Dimensions", value: "600 × 400" },
            { key: "playback", label: "Playback", value: "Animated" },
        ],
        mimeType: "image/gif",
        sizeBytes: 2048,
        thumbnailSupported: true,
        title: "anim",
        width: 600,
    };
    renderDetailsInspector(documentObject, UI_KIT, inspectorHost, {
        capabilities: createCapabilities(),
        openWithApps: [],
        preview: samplePreview,
        selectedEntries: [entries[2]],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    const detailImg = inspectorHost.querySelector(".sf-inspector-thumb-img");
    assert.equal(detailImg?.tagName, "IMG");
    assert.ok(detailImg?.src.startsWith("blob:null/view-"));
    assert.ok(inspectorHost.querySelector('[data-sf-preview-chip="dimensions"]')?.textContent.includes("600 × 400"));
    assert.equal(inspectorHost.querySelector('[data-sf-preview-chip="size"]') === null, true, "duplicate size chip must be filtered");
    assert.equal(inspectorHost.querySelector('[data-sf-preview-chip="extension"]') === null, true, "duplicate extension chip must be filtered");
    assert.ok(requests.some((req) => req.size === "lg" && req.preserveAnimation === true));

    disposeInspectorThumbnails(inspectorHost);
    disposePaneVirtualizer(refs.contentHost);
    thumbnailService.dispose();
    assert.ok(released.length >= 2, "disposing pane and thumbnail service must revoke all blob URLs");
});

test("Details Inspector renders Tier B excerpts, archive/folder samples, .nom cover thumbnails, preserves <select> focus, and keeps XSS inert", async () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const requestedTargets = [];
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    requestedTargets.push({ size: options.size, target: options.target });
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: '"cover"',
                        height: 256,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 512,
                        sourceWidth: 512,
                        status: "ready",
                        url: "blob:null/cover-thumb",
                        width: 256,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
    });

    const nomEntry = createEntry({
        isNom: true,
        name: "guide.nom",
        path: "docs/guide.nom",
        sizeBytes: 512,
    });
    const apps = [
        { id: "nvim", isDefault: true, name: "Neovim" },
        { id: "code", isDefault: false, name: "VS Code" },
    ];
    const vaultCaps = createCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" });

    // Initial render without Tier B preview yet.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: vaultCaps,
        openWithApps: apps,
        preview: null,
        selectedEntries: [nomEntry],
        thumbnailService,
    });
    const originalSelect = container.querySelector("[data-sf-opens-with]");
    assert.ok(originalSelect);
    originalSelect.focus();

    // Async Tier B preview arrives with coverRelativePath + XSS-like excerpt lines -> updates in place without stealing focus!
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: vaultCaps,
        openWithApps: apps,
        preview: {
            animated: false,
            coverRelativePath: "assets/banner.png",
            excerptLines: ["First paragraph", "<script>alert(1)</script>"],
            fileName: "guide.nom",
            height: null,
            kind: "document",
            metadata: [{ key: "blocks", label: "Blocks", value: "5" }],
            mimeType: "text/plain",
            sizeBytes: 512,
            thumbnailSupported: false,
            title: "Guide",
            width: null,
        },
        selectedEntries: [nomEntry],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.ok(container.querySelector("[data-sf-opens-with]") === originalSelect, "async Tier B preview must preserve <select> DOM node");
    assert.ok(documentObject.activeElement === originalSelect, "async Tier B preview must preserve focus on <select>");
    assert.equal(container.querySelector("script") === null, true, "excerpt must remain XSS-inert");
    assert.ok(container.querySelector("[data-sf-preview-excerpt]")?.textContent.includes("<script>alert(1)</script>"));
    assert.deepEqual(requestedTargets, [{ size: "lg", target: { kind: "vault", relativePath: "assets/banner.png" } }]);
    const coverImg = container.querySelector(".sf-inspector-thumb-img");
    assert.equal(coverImg?.tagName, "IMG");
    assert.equal(coverImg?.src, "blob:null/cover-thumb");

    // Archive and folder previews render <ul> sample lists.
    const zipEntry = createEntry({ name: "bundle.zip", path: "/home/stefan/bundle.zip", sizeBytes: 4096 });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        inQuickPreview: true,
        openWithApps: [],
        preview: {
            animated: false,
            coverRelativePath: null,
            excerptLines: ["README.md", "src/main.rs"],
            fileName: "bundle.zip",
            height: null,
            kind: "archive",
            metadata: [{ key: "entries", label: "Entries", value: "2" }],
            mimeType: "application/zip",
            sizeBytes: 4096,
            thumbnailSupported: false,
            title: "bundle",
            width: null,
        },
        selectedEntries: [zipEntry],
        thumbnailService,
    });
    assert.ok(container.querySelector(".sf-inspector-stage-quick-preview"));
    assert.equal(container.querySelector("[data-sf-preview-list]")?.querySelectorAll("li").length, 2);

    disposeInspectorThumbnails(container);
    thumbnailService.dispose();
});

test("pane view resets scrollTop when searchQuery changes and memoizes unchanged breadcrumbs to avoid scrollWidth reflow", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);

    let scrollWidthReadCount = 0;
    Object.defineProperty(refs.breadcrumbs, "scrollWidth", {
        configurable: true,
        get() {
            scrollWidthReadCount += 1;
            return 420;
        },
    });

    const baseLocation = { kind: "directory", path: "/home/stefan/Documents", title: "Documents" };
    renderPane(documentObject, UI_KIT, refs, createPaneModel({ location: baseLocation, searchQuery: "" }));
    const initialCrumb = refs.breadcrumbs.querySelector('[data-sf-crumb-path="/home/stefan/Documents"]');
    assert.ok(initialCrumb, "initial breadcrumb button must render");
    assert.equal(scrollWidthReadCount, 1, "first directory render must measure scrollWidth once");

    // Re-render same location with deeply scrolled body and whitespace-only query -> preserves scrollTop and skips breadcrumb rebuild/reflow.
    refs.body.scrollTop = 260;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: baseLocation, searchOpen: true, searchQuery: "   ", sortBy: "size" })
    );
    assert.equal(refs.body.scrollTop, 260, "whitespace-only searchQuery must not reset scrollTop");
    assert.equal(scrollWidthReadCount, 1, "unchanged breadcrumbs must skip scrollWidth layout read");
    assert.equal(
        refs.breadcrumbs.querySelector('[data-sf-crumb-path="/home/stefan/Documents"]') === initialCrumb,
        true,
        "unchanged breadcrumbs must preserve DOM node identity"
    );

    // Typing a non-empty searchQuery resets body.scrollTop to 0 without rebuilding breadcrumbs.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: baseLocation, searchOpen: true, searchQuery: "report" })
    );
    assert.equal(refs.body.scrollTop, 0, "entering searchQuery must reset scrollTop to 0");
    assert.equal(scrollWidthReadCount, 1, "searchQuery change in same folder must not trigger breadcrumb reflow");

    // Changing searchQuery again resets scrollTop to 0.
    refs.body.scrollTop = 180;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: baseLocation, searchOpen: true, searchQuery: "report final" })
    );
    assert.equal(refs.body.scrollTop, 0, "modifying searchQuery must reset scrollTop to 0");

    // Clearing searchQuery back to empty resets scrollTop to 0.
    refs.body.scrollTop = 140;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: baseLocation, searchOpen: false, searchQuery: "" })
    );
    assert.equal(refs.body.scrollTop, 0, "clearing searchQuery must reset scrollTop to 0");

    // Navigating to a different folder invalidates breadcrumb cache and reads scrollWidth once.
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: { kind: "directory", path: "/home/stefan/Downloads", title: "Downloads" } })
    );
    assert.equal(scrollWidthReadCount, 2, "navigating to new directory must rebuild breadcrumbs and read scrollWidth");
    assert.ok(refs.breadcrumbs.querySelector('[data-sf-crumb-path="/home/stefan/Downloads"]'));

    // External DOM tamper on breadcrumbs invalidates cache and rebuilds.
    refs.breadcrumbs.replaceChildren(documentObject.createElement("span"));
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ location: { kind: "directory", path: "/home/stefan/Downloads", title: "Downloads" } })
    );
    assert.equal(scrollWidthReadCount, 3, "tampered breadcrumbs must rebuild and re-measure scrollWidth");
    assert.ok(refs.breadcrumbs.querySelector('[data-sf-crumb-path="/home/stefan/Downloads"]'));
});

test("List and Grid views expose multiselectable listbox ARIA labels and non-tabbable chevron buttons inside options", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);

    const folder = createEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" });
    const file = createEntry({ name: "readme.md", path: "/home/stefan/readme.md" });

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ entries: [folder, file], viewMode: "list" })
    );
    const listBox = refs.contentHost.querySelector('[role="listbox"]');
    assert.ok(listBox, "list view must expose role=listbox");
    assert.equal(listBox.getAttribute("aria-multiselectable"), "true");
    assert.equal(listBox.getAttribute("aria-label"), "File list");

    const folderRow = refs.contentHost.querySelector(`[data-sf-entry-path="${folder.path}"]`);
    assert.equal(folderRow?.getAttribute("role"), "option");
    assert.equal(folderRow?.getAttribute("aria-label"), "docs");
    const chevron = folderRow?.querySelector(".sf-chevron-btn");
    assert.ok(chevron, "folder row must keep .sf-chevron-btn");
    assert.equal(chevron.getAttribute("data-sf-expand-dir"), folder.path);
    assert.equal(chevron.getAttribute("aria-expanded"), "false");
    assert.equal(chevron.getAttribute("tabindex"), "-1", "inline chevron button must not add tab stops inside role=option");

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ entries: [folder, file], viewMode: "grid" })
    );
    const gridBox = refs.contentHost.querySelector('[role="listbox"]');
    assert.ok(gridBox, "grid view must expose role=listbox");
    assert.equal(gridBox.getAttribute("aria-multiselectable"), "true");
    assert.equal(gridBox.getAttribute("aria-label"), "File grid");
});

test("inspector blocks 0-byte and .nom stage thumbnails even when preview.thumbnailSupported is true and updates openWithApps in place without thumbnail flicker", async () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const requestedTargets = [];
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    requestedTargets.push(options.target);
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${requestedTargets.length}"`,
                        height: 256,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 512,
                        sourceWidth: 512,
                        status: "ready",
                        url: `blob:null/insp-${requestedTargets.length}`,
                        width: 256,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
    });

    // 1. 0-byte image with preview.thumbnailSupported: true must NOT request a thumbnail.
    const zeroByteImage = createEntry({ extension: "png", name: "empty.png", path: "/home/stefan/empty.png", sizeBytes: 0 });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities(),
        openWithApps: [],
        preview: {
            animated: false,
            coverRelativePath: null,
            excerptLines: [],
            fileName: "empty.png",
            height: null,
            kind: "image",
            metadata: [],
            mimeType: "image/png",
            sizeBytes: 0,
            thumbnailSupported: true,
            title: "empty",
            width: null,
        },
        selectedEntries: [zeroByteImage],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(requestedTargets.length, 0, "0-byte file must not trigger stage thumbnail even when preview.thumbnailSupported is true");

    // 2. .nom file with preview.thumbnailSupported: true must NOT request an entry thumbnail, and must still use coverRelativePath when present.
    const nomEntry = createEntry({ extension: "nom", isNom: true, name: "doc.nom", path: "docs/doc.nom", sizeBytes: 512 });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" }),
        openWithApps: [],
        preview: {
            animated: false,
            coverRelativePath: null,
            excerptLines: ["Hello"],
            fileName: "doc.nom",
            height: null,
            kind: "document",
            metadata: [],
            mimeType: "text/plain",
            sizeBytes: 512,
            thumbnailSupported: true,
            title: "doc",
            width: null,
        },
        selectedEntries: [nomEntry],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(requestedTargets.length, 0, ".nom entry must not trigger entry thumbnail even when preview.thumbnailSupported is true");

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault" }),
        openWithApps: [],
        preview: {
            animated: false,
            coverRelativePath: "assets/cover.png",
            excerptLines: ["Hello"],
            fileName: "doc.nom",
            height: null,
            kind: "document",
            metadata: [],
            mimeType: "text/plain",
            sizeBytes: 512,
            thumbnailSupported: true,
            title: "doc",
            width: null,
        },
        selectedEntries: [nomEntry],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.deepEqual(requestedTargets, [{ kind: "vault", relativePath: "assets/cover.png" }]);

    // 3. Updating openWithApps for a normal image updates <select> and CTA in place with zero stage thumbnail teardown.
    requestedTargets.length = 0;
    const photoEntry = createEntry({ extension: "png", name: "hero.png", path: "/home/stefan/hero.png", sizeBytes: 4096 });
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: true }),
        openWithApps: [],
        selectedAppId: null,
        selectedEntries: [photoEntry],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(requestedTargets.length, 1);
    const stageBefore = container.querySelector("[data-sf-inspector-stage]");
    const imgBefore = container.querySelector(".sf-inspector-thumb-img");
    const selectBefore = container.querySelector("[data-sf-opens-with]");
    const ctaBefore = container.querySelector("[data-sf-inspector-open]");
    assert.ok(stageBefore && imgBefore && selectBefore && ctaBefore);
    assert.equal(stageBefore.getAttribute("data-sf-thumb-state"), "ready");
    selectBefore.focus();

    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: true }),
        openWithApps: [
            { id: "loupe", isDefault: true, name: "Image Viewer" },
            { id: "gimp", isDefault: false, name: "GIMP" },
        ],
        selectedAppId: "gimp",
        selectedEntries: [photoEntry],
        thumbnailService,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(container.querySelector("[data-sf-inspector-stage]") === stageBefore, true, "openWithApps update must keep previewStage DOM node");
    assert.equal(container.querySelector(".sf-inspector-thumb-img") === imgBefore, true, "openWithApps update must keep thumbnail <img> without flicker");
    assert.equal(container.querySelector("[data-sf-opens-with]") === selectBefore, true, "openWithApps update must keep <select> DOM node");
    assert.equal(container.querySelector("[data-sf-inspector-open]") === ctaBefore, true, "openWithApps update must keep CTA button");
    assert.equal(documentObject.activeElement === selectBefore, true, "openWithApps update must preserve focus on <select>");
    assert.equal(requestedTargets.length, 1, "openWithApps update must not re-request stage thumbnail");
    assert.equal(selectBefore.children.length, 2);
    assert.equal(selectBefore.value, "gimp");
    assert.equal(ctaBefore.textContent.includes("Open with GIMP"), true);

    // Removing the previously selected app falls back to default app in place.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities: createCapabilities({ canOpenWith: true }),
        openWithApps: [{ id: "loupe", isDefault: true, name: "Image Viewer" }],
        selectedAppId: "gimp",
        selectedEntries: [photoEntry],
        thumbnailService,
    });
    assert.equal(selectBefore.children.length, 1);
    assert.equal(selectBefore.value, "loupe");
    assert.equal(ctaBefore.textContent.includes("Open with Image Viewer"), true);

    disposeInspectorThumbnails(container);
    thumbnailService.dispose();
});

test("cohesive view split modules expose expected direct exports without pass-through barrels", async () => {
    const [paneItems, inspectorPreview, settingsView] = await Promise.all([
        import("../ui/views/file_browser_pane_items.js"),
        import("../ui/views/file_browser_inspector_preview.js"),
        import("../ui/views/file_browser_settings_view.js"),
    ]);
    assert.equal(typeof paneItems.buildGridTile, "function");
    assert.equal(typeof paneItems.buildListColumnHeader, "function");
    assert.equal(typeof paneItems.buildListRow, "function");
    assert.equal(typeof inspectorPreview.buildPreviewSectionSignature, "function");
    assert.equal(typeof inspectorPreview.resolveStageThumbnailBindingSpec, "function");
    assert.equal(typeof inspectorPreview.syncInspectorStageThumbnail, "function");
    assert.equal(typeof inspectorPreview.syncTierBPreviewSection, "function");
    assert.equal(settingsView.buildSettingsDom === buildSettingsDom, true, "settings view must export buildSettingsDom directly");
    assert.equal(settingsView.renderSettingsState === renderSettingsState, true, "settings view must export renderSettingsState directly");
});

test("openEntryPreviewModal closes on lifecycleSignal abort and validates inspectorPreviewKey against buildPreviewCacheKey", async (t) => {
    const documentObject = new MockDocument();
    const overlays = UI_KIT.overlays.createOverlayService({ documentObject, shell: {} });
    const lifecycleController = new AbortController();
    t.after(() => {
        overlays.dispose();
        lifecycleController.abort();
    });

    const entryV1 = createEntry({
        modifiedAtMs: 1796551000000,
        name: "notes.txt",
        path: "/home/stefan/notes.txt",
        sizeBytes: 512,
    });
    const entryV2 = createEntry({
        modifiedAtMs: 1796559000000,
        name: "notes.txt",
        path: "/home/stefan/notes.txt",
        sizeBytes: 1024,
    });

    let inspectCalls = 0;
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({ canOpenWith: false });
    state.thumbnailService = /** @type {any} */ ({
        hasPreviews: true,
        hasThumbnails: false,
        async inspectEntryPreview(targetEntry) {
            inspectCalls += 1;
            return {
                animated: false,
                coverRelativePath: null,
                excerptLines: [`Fresh size ${targetEntry.sizeBytes}`],
                fileName: targetEntry.name,
                height: null,
                kind: "text",
                metadata: [],
                mimeType: "text/plain",
                sizeBytes: targetEntry.sizeBytes,
                thumbnailSupported: false,
                title: targetEntry.name,
                width: null,
            };
        },
    });

    const staleTarget = resolveThumbnailTarget(entryV1, "system");
    assert.ok(staleTarget !== null);
    state.pane.inspectorPreviewPath = entryV1.path;
    state.pane.inspectorPreviewKey = buildPreviewCacheKey(staleTarget, entryV1);
    state.pane.inspectorPreview = {
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Stale cached text"],
        fileName: "notes.txt",
        height: null,
        kind: "text",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 512,
        thumbnailSupported: false,
        title: "notes.txt",
        width: null,
    };

    // 1. Stale inspectorPreviewKey (in-place modified file) must NOT show stale excerpt and must re-fetch.
    openEntryPreviewModal({
        adapter: /** @type {any} */ ({ async listOpenWithApps() { return []; } }),
        documentObject,
        entry: entryV2,
        lifecycleSignal: lifecycleController.signal,
        onOpenEntry: async () => {},
        overlays,
        state,
        useFileHandling: true,
    });
    assert.equal(overlays.isModalOpen(), true);
    assert.equal(documentObject.body.textContent.includes("Stale cached text"), false, "stale cached preview must be skipped");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(inspectCalls, 1, "modified entry must fetch fresh Tier B preview");
    assert.equal(documentObject.body.textContent.includes("Fresh size 1024"), true);

    // Aborting lifecycleSignal closes the open Quick Preview modal cleanly.
    lifecycleController.abort();
    assert.equal(overlays.isModalOpen(), false, "lifecycleSignal abort must close Quick Preview modal");

    // 2. Matching inspectorPreviewKey reuses cached preview without calling inspectEntryPreview.
    const lifecycle2 = new AbortController();
    t.after(() => lifecycle2.abort());
    inspectCalls = 0;
    openEntryPreviewModal({
        adapter: /** @type {any} */ ({ async listOpenWithApps() { return []; } }),
        documentObject,
        entry: entryV1,
        lifecycleSignal: lifecycle2.signal,
        onOpenEntry: async () => {},
        overlays,
        state,
        useFileHandling: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(inspectCalls, 0, "fresh matching inspectorPreviewKey must reuse cached preview");
    assert.equal(documentObject.body.textContent.includes("Stale cached text"), true);
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(overlays.isModalOpen(), false);

    // 3. Absent inspectorPreviewKey falls back to inspectorPreviewPath equality.
    state.pane.inspectorPreviewKey = null;
    openEntryPreviewModal({
        adapter: /** @type {any} */ ({ async listOpenWithApps() { return []; } }),
        documentObject,
        entry: entryV2,
        lifecycleSignal: lifecycle2.signal,
        onOpenEntry: async () => {},
        overlays,
        state,
        useFileHandling: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(inspectCalls, 0, "null inspectorPreviewKey falls back to inspectorPreviewPath");
    assert.equal(documentObject.body.textContent.includes("Stale cached text"), true);
    lifecycle2.abort();
    assert.equal(overlays.isModalOpen(), false);
});

test("openBatchRenameModal resolves null on disposed overlays, tolerates omitted lifecycleSignal, and ignores IME composing Enter", async (t) => {
    const documentObject = new MockDocument();
    const overlays = UI_KIT.overlays.createOverlayService({ documentObject, shell: {} });
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({ canWrite: true });
    const entries = [
        createEntry({ name: "a.txt", path: "/home/stefan/a.txt" }),
        createEntry({ name: "b.txt", path: "/home/stefan/b.txt" }),
    ];
    t.after(() => overlays.dispose());

    // 1. Omitted lifecycleSignal + IME composing Enter does not submit; real Enter submits and stops propagation.
    const modalPromise = openBatchRenameModal({
        adapter: {
            async listDirectory() {
                return { entries, parentPath: "/home/stefan", path: "/home/stefan", truncated: false };
            },
        },
        documentObject,
        entries,
        overlays,
        state,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const patternInput = documentObject.body.querySelector("[data-sf-batch-pattern]");
    assert.ok(patternInput !== null);
    let stopped = false;
    patternInput.dispatchEvent({
        isComposing: true,
        key: "Enter",
        stopPropagation() {
            stopped = true;
        },
        type: "keydown",
    });
    assert.equal(overlays.isModalOpen(), true, "IME composing Enter must not submit batch rename");
    assert.equal(stopped, false);

    patternInput.dispatchEvent({
        isComposing: false,
        key: "Enter",
        stopPropagation() {
            stopped = true;
        },
        type: "keydown",
    });
    const plan = await modalPromise;
    assert.ok(plan !== null && plan.canExecute === true);
    assert.equal(stopped, true, "non-composing Enter must stopPropagation");
    assert.equal(overlays.isModalOpen(), false);

    // 2. Disposed overlays resolves null immediately instead of hanging.
    overlays.dispose();
    const disposedResult = await openBatchRenameModal({
        adapter: {},
        documentObject,
        entries,
        overlays,
        state,
    });
    assert.equal(disposedResult, null, "disposed overlays must resolve null immediately");

    // 3. Missing showCustomModal resolves null immediately.
    const missingOverlayResult = await openBatchRenameModal({
        adapter: {},
        documentObject,
        entries,
        overlays: /** @type {any} */ ({}),
        state,
    });
    assert.equal(missingOverlayResult, null);
});

test("thumbnail bindings handle img error events with generation guards and release handles if onReady throws", async (t) => {
    const documentObject = new MockDocument();
    const lifecycle = new AbortController();
    const releasedUrls = [];
    let reqSeq = 0;
    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request() {
                    reqSeq += 1;
                    const url = `blob:null/err-test-${reqSeq}`;
                    return {
                        animated: true,
                        cacheHit: false,
                        contentType: "image/gif",
                        etag: `"${reqSeq}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url,
                        width: 64,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        maxCacheEntries: 1,
    });
    t.after(() => {
        service.dispose();
        lifecycle.abort();
    });

    // 1. Inspector <img> decode error restores placeholder, releases handle, clears animated attr, and shows Retry.
    const stage = documentObject.createElement("div");
    const placeholder = documentObject.createElement("span");
    stage.appendChild(placeholder);
    documentObject.body.appendChild(stage);
    const binding = service.bindInspectorStage({
        documentObject,
        entry: createEntry({ extension: "gif", name: "anim.gif", path: "/home/stefan/anim.gif" }),
        mode: "system",
        placeholderElement: placeholder,
        preserveAnimation: true,
        size: "lg",
        stageElement: stage,
        ui: UI_KIT,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const stageImg = stage.querySelector("img");
    assert.ok(stageImg !== null);
    assert.equal(stage.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(stage.getAttribute("data-sf-thumb-animated"), "true");

    stageImg.dispatchEvent({ type: "error" });
    assert.equal(stage.getAttribute("data-sf-thumb-state"), "error");
    assert.equal(stage.getAttribute("data-sf-thumb-error-code"), "thumbnail_load_failed");
    assert.equal(stage.getAttribute("data-sf-thumb-animated"), null);
    assert.equal(stage.querySelector("[data-sf-thumb-animated-badge]") === null, true);
    assert.equal(placeholder.hidden, false);
    assert.equal(stageImg.hidden, true);
    assert.equal(stageImg.getAttribute("src"), null);
    assert.ok(stage.querySelector("[data-sf-thumb-retry]") !== null, "decode error must expose Retry button");
    binding.dispose();

    // 2. Pane scope <img> decode error restores placeholder, releases handle, clears animated attr, and invokes onError.
    const paneScope = service.createPaneScope({ documentObject, globalObject: {} });
    const tile1 = documentObject.createElement("div");
    const ph1 = documentObject.createElement("span");
    const img1 = documentObject.createElement("img");
    tile1.append(ph1, img1);
    documentObject.body.appendChild(tile1);
    const paneErrors = [];
    paneScope.registerSlot({
        entry: createEntry({ extension: "gif", name: "bad-decode.gif", path: "/home/stefan/bad-decode.gif" }),
        imageElement: img1,
        mode: "system",
        onError(_error, code) {
            paneErrors.push(code);
        },
        placeholderElement: ph1,
        preserveAnimation: true,
        size: "md",
        tileElement: tile1,
    });
    paneScope.observeAll();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(tile1.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(tile1.getAttribute("data-sf-thumb-animated"), "true");

    img1.dispatchEvent({ type: "error" });
    assert.equal(tile1.getAttribute("data-sf-thumb-state"), "error");
    assert.equal(tile1.getAttribute("data-sf-thumb-error-code"), "thumbnail_load_failed");
    assert.equal(tile1.getAttribute("data-sf-thumb-animated"), null);
    assert.equal(ph1.hidden, false);
    assert.equal(img1.hidden, true);
    assert.deepEqual(paneErrors, ["thumbnail_load_failed"]);

    // 3. If slot.onReady throws after acquiring a handle, loadSlot catch releases the handle and clears animated attr.
    const tile2 = documentObject.createElement("div");
    const ph2 = documentObject.createElement("span");
    const img2 = documentObject.createElement("img");
    tile2.append(ph2, img2);
    documentObject.body.appendChild(tile2);
    const onReadyErrors = [];
    paneScope.registerSlot({
        entry: createEntry({ extension: "gif", name: "throw-ready.gif", path: "/home/stefan/throw-ready.gif" }),
        imageElement: img2,
        mode: "system",
        onError(_error, code) {
            onReadyErrors.push(code);
        },
        onReady() {
            throw new Error("onReady callback boom");
        },
        placeholderElement: ph2,
        preserveAnimation: true,
        size: "md",
        tileElement: tile2,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(tile2.getAttribute("data-sf-thumb-state"), "error");
    assert.equal(tile2.getAttribute("data-sf-thumb-animated"), null);
    assert.equal(ph2.hidden, false);
    assert.equal(img2.hidden, true);
    assert.equal(onReadyErrors.length, 1);

    // Loading a 4th item with maxCacheEntries=1 proves tile1 and tile2 released their handles so LRU can evict them.
    const tile3 = documentObject.createElement("div");
    const ph3 = documentObject.createElement("span");
    const img3 = documentObject.createElement("img");
    tile3.append(ph3, img3);
    documentObject.body.appendChild(tile3);
    paneScope.registerSlot({
        entry: createEntry({ extension: "png", name: "evict.png", path: "/home/stefan/evict.png" }),
        imageElement: img3,
        mode: "system",
        placeholderElement: ph3,
        size: "md",
        tileElement: tile3,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(releasedUrls.length >= 2, true, "error/throw paths must release acquired thumbnail handles");
    paneScope.dispose();
});

test("list column header sync updates aria-sort and chevron in place without destroying focused header buttons across <=200 and >200 rows", () => {
    const documentObject = new MockDocument();

    for (const rowCount of [12, VIRTUALIZE_THRESHOLD + 60]) {
        const refs = buildPaneDom(documentObject, UI_KIT);
        documentObject.body.appendChild(refs.root);
        refs.body.clientWidth = 680;
        refs.body.clientHeight = 400;
        const rows = createVirtualRows(rowCount);

        renderPane(
            documentObject,
            UI_KIT,
            refs,
            createPaneModel({
                sortBy: "name",
                sortDirection: "asc",
                viewMode: "list",
                visibleRows: rows,
            })
        );
        const headerBefore = refs.contentHost.querySelector(".sf-list-header");
        const sizeCol = headerBefore?.querySelector('[data-sf-sort-column="size"]');
        const sizeBtn = sizeCol?.querySelector("button");
        assert.ok(headerBefore && sizeCol && sizeBtn);
        sizeBtn.focus();

        // Re-render with updated sort column & direction (new rows array as on sort).
        renderPane(
            documentObject,
            UI_KIT,
            refs,
            createPaneModel({
                sortBy: "size",
                sortDirection: "desc",
                viewMode: "list",
                visibleRows: [...rows].reverse(),
            })
        );
        const headerAfter = refs.contentHost.querySelector(".sf-list-header");
        const sizeColAfter = headerAfter?.querySelector('[data-sf-sort-column="size"]');
        const sizeBtnAfter = sizeColAfter?.querySelector("button");
        assert.equal(headerAfter === headerBefore, true, `rowCount=${rowCount}: list header must update in place`);
        assert.equal(sizeBtnAfter === sizeBtn, true, `rowCount=${rowCount}: sort button DOM identity must stay preserved`);
        assert.equal(documentObject.activeElement === sizeBtn, true, `rowCount=${rowCount}: keyboard focus on sort header must stay preserved`);
        assert.equal(sizeCol.getAttribute("aria-sort"), "descending");
        assert.equal(sizeBtn.classList.contains("sf-list-header-btn-active"), true);
        assert.equal(sizeBtn.querySelector("polyline")?.getAttribute("points"), CHEVRON_DOWN_POINTS);
        assert.equal(
            headerAfter?.querySelector('[data-sf-sort-column="name"]')?.getAttribute("aria-sort"),
            "none"
        );
        disposePaneVirtualizer(refs.contentHost);
    }
});

test("IntersectionObserver.observe is never called on detached nodes during virtualized scroll, virtual reuse, or keyed non-virtual reuse", () => {
    const documentObject = new MockDocument();
    const observedConnectionStates = [];
    class ConnectedCheckingObserver {
        constructor(callback) {
            this.callback = callback;
        }
        disconnect() {}
        observe(target) {
            observedConnectionStates.push(Boolean(target.isConnected));
        }
        unobserve() {}
    }

    const fakeGlobal = { IntersectionObserver: ConnectedCheckingObserver };
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request() {
                    return { animated: false, mimeType: "image/png", status: "unsupported" };
                },
            }),
        }),
        globalObject: fakeGlobal,
        lifecycleSignal: lifecycle.signal,
    });

    const makeImageRows = (count, prefix) =>
        Array.from({ length: count }, (_, index) => ({
            depth: 0,
            entry: createEntry({
                extension: "png",
                name: `${prefix}-${index}.png`,
                path: `/home/stefan/${prefix}-${index}.png`,
                sizeBytes: 1024 + index,
            }),
            expanded: false,
        }));

    // 1. Virtualized (>200) initial mount, scroll, and virtualized reuse.
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);
    refs.body.clientWidth = 680;
    refs.body.clientHeight = 400;
    const manyRows = makeImageRows(VIRTUALIZE_THRESHOLD + 80, "v");
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            globalObject: fakeGlobal,
            thumbnailService,
            viewMode: "grid",
            visibleRows: manyRows,
        })
    );
    refs.body.scrollTop = 18 + 25 * 192;
    refs.body.dispatchEvent({ type: "scroll" });

    // Re-render virtualized view with fresh rows (exercises tryReuseVirtualizedView).
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            globalObject: fakeGlobal,
            thumbnailService,
            viewMode: "grid",
            visibleRows: makeImageRows(VIRTUALIZE_THRESHOLD + 90, "v2"),
        })
    );

    // 2. Non-virtualized (<=200) initial mount + keyed reuse inserting a new image row.
    const fewRows = makeImageRows(4, "k");
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            globalObject: fakeGlobal,
            thumbnailService,
            viewMode: "list",
            visibleRows: fewRows,
        })
    );
    const firstNode = refs.contentHost.querySelector(`[data-sf-entry-path="${fewRows[0].entry.path}"]`);
    assert.ok(firstNode !== null);
    const updatedFewRows = [
        fewRows[1],
        fewRows[0],
        {
            depth: 0,
            entry: createEntry({ extension: "png", name: "k-added.png", path: "/home/stefan/k-added.png", sizeBytes: 500 }),
            expanded: false,
        },
    ];
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            globalObject: fakeGlobal,
            thumbnailService,
            viewMode: "list",
            visibleRows: updatedFewRows,
        })
    );
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${fewRows[0].entry.path}"]`) === firstNode,
        true,
        "keyed non-virtualized reuse must preserve surviving DOM row identity across reorder + insert"
    );

    assert.equal(observedConnectionStates.length > 0, true, "observer.observe must have been exercised");
    assert.equal(
        observedConnectionStates.every((connected) => connected === true),
        true,
        "observer.observe must NEVER be called on a detached node"
    );

    disposePaneVirtualizer(refs.contentHost);
    thumbnailService.dispose();
    lifecycle.abort();
});

test("resolveStageThumbnailBindingSpec normalizes leading-dot and omitted .nom extensions and menus disable Compress when canCompressInLocation is false", () => {
    const mockThumbService = /** @type {any} */ ({ hasThumbnails: true });
    const model = { capabilities: createCapabilities({ mode: "vault" }), inQuickPreview: false };
    const preview = /** @type {any} */ ({
        coverRelativePath: "assets/cover.png",
        thumbnailSupported: true,
    });

    const dottedNom = createEntry({ extension: ".nom", isNom: false, name: "doc.nom", path: "docs/doc.nom", sizeBytes: 128 });
    const omittedExtNom = createEntry({ extension: "", isNom: false, name: "guide.NOM", path: "docs/guide.NOM", sizeBytes: 128 });
    const dottedSpec = resolveStageThumbnailBindingSpec(dottedNom, model, preview, mockThumbService);
    const omittedSpec = resolveStageThumbnailBindingSpec(omittedExtNom, model, preview, mockThumbService);
    assert.deepEqual(dottedSpec?.targetOverride, { kind: "vault", relativePath: "assets/cover.png" });
    assert.deepEqual(omittedSpec?.targetOverride, { kind: "vault", relativePath: "assets/cover.png" });

    // Menu Compress gating when canCompressInLocation is false vs true/omitted.
    const fileEntry = createEntry({ name: "report.txt", path: "/home/stefan/report.txt" });
    const baseOpts = {
        actions: /** @type {any} */ ({
            compressEntries() {},
            copyPath() {},
            copyToClipboard() {},
            cutToClipboard() {},
            deleteEntriesPermanently() {},
            emptyTrash() {},
            openEntry() {},
            openInNewWindow() {},
            openTerminal() {},
            pasteIntoFolder() {},
            previewEntry() {},
            renameEntry() {},
            restoreTrashEntries() {},
            revealInExplorer() {},
            toggleExecutable() {},
            togglePin() {},
            trashEntries() {},
        }),
        capabilities: createCapabilities({ canCompress: true }),
        isPinned: false,
        isTrashView: false,
        openWithApps: [],
        selectedEntries: [fileEntry],
    };
    const disabledMenu = buildEntryContextMenu(fileEntry, { ...baseOpts, canCompressInLocation: false });
    const enabledMenu = buildEntryContextMenu(fileEntry, baseOpts);
    assert.equal(
        disabledMenu.find((item) => item.type !== "separator" && item.label === "Compress")?.disabled,
        true,
        "Compress must be disabled when canCompressInLocation is false"
    );
    assert.equal(
        enabledMenu.find((item) => item.type !== "separator" && item.label === "Compress")?.disabled,
        false,
        "Compress must remain enabled by default when capabilities.canCompress is true"
    );
});

test("file_icons caches and clones SVG templates on cloneNode-capable documents and matches MockDocument output", () => {
    const mockDoc = new MockDocument();
    const docWithClone = new MockDocument();
    let createNsCalls = 0;
    const origCreateNs = docWithClone.createElementNS.bind(docWithClone);
    const attachCloneNode = (element) => {
        element.cloneNode = (deep) => {
            const copy = origCreateNs(element.namespaceURI, element.tagName.toLowerCase());
            for (const [key, value] of element.attributes.entries()) {
                copy.setAttribute(key, value);
            }
            if (deep) {
                for (const child of element.childNodes) {
                    if (child.nodeType === 3) {
                        copy.appendChild(docWithClone.createTextNode(child.textContent));
                    } else {
                        copy.appendChild(child.cloneNode(true));
                    }
                }
            }
            attachCloneNode(copy);
            return copy;
        };
    };
    docWithClone.createElementNS = (ns, tag) => {
        createNsCalls += 1;
        const el = origCreateNs(ns, tag);
        attachCloneNode(el);
        return el;
    };

    const uiIcon1 = createUiIcon(docWithClone, UI_KIT.dom, "folder", "sf-row-icon");
    const callsAfterFirstUi = createNsCalls;
    const uiIcon2 = createUiIcon(docWithClone, UI_KIT.dom, "folder", "sf-other-icon", "sm");
    assert.equal(createNsCalls, callsAfterFirstUi, "subsequent createUiIcon calls must clone cached SVG template");
    assert.equal(uiIcon1 !== uiIcon2, true);
    assert.equal(uiIcon2.classList.contains("skit-icon-sm"), true);
    assert.equal(uiIcon2.classList.contains("sf-other-icon"), true);

    const pngEntry = createEntry({ extension: "png", name: "photo.png" });
    const webpEntry = createEntry({ extension: "webp", name: "banner.webp" });
    const tile1 = createPreviewPlaceholderSvg(docWithClone, UI_KIT.dom, pngEntry, "tile");
    const callsAfterFirstPlaceholder = createNsCalls;
    const tile2 = createPreviewPlaceholderSvg(docWithClone, UI_KIT.dom, webpEntry, "tile");
    assert.equal(
        createNsCalls,
        callsAfterFirstPlaceholder,
        "subsequent createPreviewPlaceholderSvg calls for same (variant, category) must clone cached template"
    );
    assert.equal(tile1.querySelector("text")?.textContent, "PNG");
    assert.equal(tile2.querySelector("text")?.textContent, "WEBP");

    // MockDocument (without cloneNode) produces identical icon and placeholder structure.
    const mockRowIcon = createEntryRowIcon(mockDoc, UI_KIT.dom, pngEntry, "sf-row-icon");
    assert.equal(mockRowIcon.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(mockRowIcon.getAttribute("stroke-width"), "1.8");
    assert.equal(mockRowIcon.classList.contains("sf-cat-image"), true);
    assert.equal(mockRowIcon.classList.contains("sf-row-icon"), true);
    const mockPlaceholder = createPreviewPlaceholderSvg(mockDoc, UI_KIT.dom, webpEntry, "tile");
    assert.equal(mockPlaceholder.querySelector("text")?.textContent, "WEBP");
});

test("renderLeftSidebar toggles .sf-sidebar-item-active in place across navigation and renderPane schedules breadcrumb scroll via rAF", () => {
    const documentObject = new MockDocument();
    const sidebarRefs = buildLeftPanelDom(documentObject, UI_KIT);
    documentObject.body.appendChild(sidebarRefs.root);
    const places = [
        { icon: "home", id: "home", kind: "home", label: "Home", path: "/home/stefan" },
        { icon: "documents", id: "docs", kind: "user_dir", label: "Documents", path: "/home/stefan/Documents" },
    ];

    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan", title: "Home" },
        mode: "system",
        places,
    });
    const homeBtn = sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan"]');
    const docsBtn = sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]');
    const recentsBtn = sidebarRefs.viewsList.querySelector('[data-sf-view-kind="recents"]');
    assert.ok(homeBtn && docsBtn && recentsBtn);
    assert.equal(homeBtn.classList.contains("sf-sidebar-item-active"), true);
    docsBtn.focus();

    // Navigating to Documents toggles active class in place without destroying buttons or losing focus.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "/home/stefan/Documents", title: "Documents" },
        mode: "system",
        places,
    });
    assert.equal(sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan"]') === homeBtn, true);
    assert.equal(sidebarRefs.placesList.querySelector('[data-sf-place-path="/home/stefan/Documents"]') === docsBtn, true);
    assert.equal(documentObject.activeElement === docsBtn, true, "in-place active toggle must preserve focus");
    assert.equal(homeBtn.classList.contains("sf-sidebar-item-active"), false);
    assert.equal(docsBtn.classList.contains("sf-sidebar-item-active"), true);

    // Switching to Recents view also toggles in place.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "recents", path: "", title: "Recents" },
        mode: "system",
        places,
    });
    assert.equal(sidebarRefs.viewsList.querySelector('[data-sf-view-kind="recents"]') === recentsBtn, true);
    assert.equal(docsBtn.classList.contains("sf-sidebar-item-active"), false);
    assert.equal(recentsBtn.classList.contains("sf-sidebar-item-active"), true);

    // renderPane schedules scrollBreadcrumbsToEnd via requestAnimationFrame when available.
    const paneRefs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(paneRefs.root);
    let scrollWidthReads = 0;
    Object.defineProperty(paneRefs.breadcrumbs, "scrollWidth", {
        configurable: true,
        get() {
            scrollWidthReads += 1;
            return 510;
        },
    });
    /** @type {Array<Function>} */
    const queuedFrames = [];
    const cancelledFrames = [];
    const rafGlobal = {
        cancelAnimationFrame(id) {
            cancelledFrames.push(id);
        },
        requestAnimationFrame(cb) {
            queuedFrames.push(cb);
            return queuedFrames.length;
        },
    };
    renderPane(
        documentObject,
        UI_KIT,
        paneRefs,
        createPaneModel({
            globalObject: rafGlobal,
            location: { kind: "directory", path: "/home/stefan/A", title: "A" },
        })
    );
    assert.equal(scrollWidthReads, 0, "rAF-scheduled breadcrumb scroll must not read scrollWidth synchronously");
    assert.equal(queuedFrames.length, 1);

    // Second navigation cancels prior queued frame and coalesces to latest.
    renderPane(
        documentObject,
        UI_KIT,
        paneRefs,
        createPaneModel({
            globalObject: rafGlobal,
            location: { kind: "directory", path: "/home/stefan/B", title: "B" },
        })
    );
    assert.deepEqual(cancelledFrames, [1]);
    assert.equal(queuedFrames.length, 2);
    queuedFrames[1]();
    assert.equal(scrollWidthReads, 1);
    assert.equal(paneRefs.breadcrumbs.scrollLeft, 510);
});

test("renderPane unchanged-visibleRows fast path preserves nodes across <=200 and >200 rows and measures virtual viewport before chrome writes", () => {
    const documentObject = new MockDocument();

    // 1. Unchanged visibleRows fast path preserves DOM nodes while syncing header & selection/cut/cursor.
    for (const rowCount of [8, VIRTUALIZE_THRESHOLD + 40]) {
        const refs = buildPaneDom(documentObject, UI_KIT);
        documentObject.body.appendChild(refs.root);
        refs.body.clientWidth = 680;
        refs.body.clientHeight = 400;
        const rows = createVirtualRows(rowCount);

        renderPane(
            documentObject,
            UI_KIT,
            refs,
            createPaneModel({
                cursorId: rows[0].entry.path,
                selectedIds: new Set([rows[0].entry.path]),
                sortBy: "name",
                sortDirection: "asc",
                viewMode: "list",
                visibleRows: rows,
            })
        );
        const row0Before = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`);
        const row1Before = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[1].entry.path}"]`);
        assert.ok(row0Before && row1Before);

        renderPane(
            documentObject,
            UI_KIT,
            refs,
            createPaneModel({
                cursorId: rows[1].entry.path,
                cutPaths: new Set([rows[1].entry.path]),
                selectedIds: new Set([rows[1].entry.path]),
                sortBy: "size",
                sortDirection: "desc",
                viewMode: "list",
                visibleRows: rows,
            })
        );
        assert.equal(
            refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`) === row0Before,
            true,
            `rowCount=${rowCount}: unchanged visibleRows must preserve row 0 node`
        );
        assert.equal(
            refs.contentHost.querySelector(`[data-sf-entry-path="${rows[1].entry.path}"]`) === row1Before,
            true,
            `rowCount=${rowCount}: unchanged visibleRows must preserve row 1 node`
        );
        assert.equal(row0Before.classList.contains("sf-item-selected"), false);
        assert.equal(row1Before.classList.contains("sf-item-selected"), true);
        assert.equal(row1Before.classList.contains("sf-item-cursor"), true);
        assert.equal(row1Before.classList.contains("sf-item-cut"), true);
        assert.equal(
            refs.contentHost.querySelector('[data-sf-sort-column="size"]')?.getAttribute("aria-sort"),
            "descending"
        );
        disposePaneVirtualizer(refs.contentHost);
    }

    // 2. Virtualized renderPane reads scrollContainer layout BEFORE writing breadcrumbs/scrollTop.
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);
    const events = [];
    Object.defineProperty(refs.body, "clientWidth", {
        configurable: true,
        get() {
            events.push("readClientWidth");
            return 680;
        },
    });
    Object.defineProperty(refs.body, "clientHeight", {
        configurable: true,
        get() {
            events.push("readClientHeight");
            return 400;
        },
    });
    const originalReplaceBreadcrumbs = refs.breadcrumbs.replaceChildren.bind(refs.breadcrumbs);
    refs.breadcrumbs.replaceChildren = (...nodes) => {
        events.push("writeBreadcrumbs");
        return originalReplaceBreadcrumbs(...nodes);
    };

    const bigRows = createVirtualRows(VIRTUALIZE_THRESHOLD + 50);
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan/Big", title: "Big" },
            viewMode: "list",
            visibleRows: bigRows,
        })
    );
    const firstReadIdx = events.indexOf("readClientWidth");
    const firstCrumbWriteIdx = events.indexOf("writeBreadcrumbs");
    assert.equal(firstReadIdx >= 0 && firstCrumbWriteIdx > firstReadIdx, true, "virtual viewport read must precede breadcrumb DOM write");
    disposePaneVirtualizer(refs.contentHost);
});
