// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import { buildExplorerActions } from "../ui/file_browser_actions.js";
import {
    buildLeftFooterDom,
    buildLeftPanelDom,
    buildRightInspectorDom,
    buildSettingsDom,
    nextViewModeInCycle,
    renderLeftFooterState,
    renderLeftSidebar,
    renderSettingsState,
    renderSortPopoverContent,
} from "../ui/file_browser_chrome_view.js";
import { disposeInspectorThumbnails, renderDetailsInspector } from "../ui/file_browser_inspector_view.js";
import {
    bindPaneInteractions,
    clearPinnedReorderIndicator,
    resolveExplorerDropTarget,
} from "../ui/file_browser_interactions.js";
import {
    buildMenuActionHandlers,
    openEmptyContextMenuAction,
    openEntryContextMenuAction,
    openPlaceContextMenuAction,
} from "../ui/file_browser_menu_actions.js";
import { createExplorerLocation, getExplorerViewState } from "../ui/file_browser_model.js";
import {
    buildPaneDom,
    disposePaneVirtualizer,
    getPaneEntryElement,
    getPaneScrollContainer,
    renderPane,
    scrollPaneCursorIntoView,
    syncPaneSelectionDom,
} from "../ui/file_browser_pane_view.js";
import { createExplorerShortcutManager } from "../ui/file_browser_shortcuts.js";
import { createInitialExplorerState, indexVisibleRows } from "../ui/file_browser_state.js";
import { createExplorerThumbnailService } from "../ui/file_browser_thumbnails.js";
import {
    EMPTY_STRING_SET,
    getExplorerStyleScope,
    getFirstElementChild,
    isPointInPositiveRect,
    resolveEventElement,
} from "../ui/file_browser_ui_helpers.js";
import {
    computeGridColumnCount,
    computeVirtualWindow,
    LIST_HEADER_HEIGHT_PX,
    LIST_ROW_HEIGHT_PX,
    VIRTUALIZE_OVERSCAN_ROWS,
    VIRTUALIZE_THRESHOLD,
} from "../ui/file_browser_virtualizer.js";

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
    assert.equal(root.querySelector("img"), null, "untrusted filename must not inject <img> element");
    assert.equal(root.querySelector("script"), null, "untrusted filename must not inject <script> element");
    for (const node of root.querySelectorAll("svg")) {
        assert.equal(node.getAttribute("onload"), null, "SVG node must not carry inline onload handler");
        assert.equal(node.getAttribute("onerror"), null, "SVG node must not carry inline onerror handler");
    }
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
    assert.equal(container.querySelector("[data-sf-opens-with]"), null);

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
    assert.equal(documentObject.activeElement, originalSelect);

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

    // Changing entry metadata (sizeBytes) must rebuild DOM.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry, sizeBytes: 4096 }],
    });
    const metadataRebuiltSelect = container.querySelector("[data-sf-opens-with]");
    assert.equal(Boolean(metadataRebuiltSelect && metadataRebuiltSelect !== updatedSelect), true);
    assert.ok(container.textContent.includes("4.0 KB"));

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
    assert.equal(container.querySelector("[data-sf-inspector-open]"), null);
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
    assert.equal(container.querySelector("[data-sf-inspector-open]"), null);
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
    assert.equal(sidebarRefs.viewsList.querySelector('[data-sf-view-kind="trash"]'), null);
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
    assert.ok(settingsRefs.modeNote.textContent.includes("Read, Write, Trash, Launch"));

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
    assert.equal(refs.contentHost.querySelector('[data-sf-expand-dir="/home/stefan/docs"]'), null);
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
    assert.equal(refs.contentHost.querySelector(".sf-columns-view"), null);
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
    assert.equal(getFirstElementChild(host), null);
    const child = documentObject.createElement("span");
    host.appendChild(child);
    assert.equal(getFirstElementChild(host), child);
    assert.equal(resolveEventElement(child), child);
    assert.equal(resolveEventElement({ nodeType: 3, parentNode: child }), child);
    assert.equal(resolveEventElement(null), null);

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
        rootItem.querySelector(subpathClass),
        null,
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
    assert.equal(refs.contentHost.querySelector(subpathClass), null, `${viewMode} non-search view must omit subpath`);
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
        folderItem.querySelector('[data-sf-flag="executable"]'),
        null,
        `${viewMode} directories must never render executable badge`
    );
    assert.equal(folderItem.querySelector('[data-sf-flag="readonly"]')?.title, "Read-only");

    assert.equal(plainItem.querySelector(flagsWrapperClass), null, `${viewMode} plain file must omit flag wrapper`);
    assert.equal(plainItem.querySelector("[data-sf-flag]"), null);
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
    assert.equal(refs.contentHost.querySelector(`[data-sf-entry-path="${rows[350].entry.path}"]`), null);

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
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`),
        null,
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
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[390].entry.path}"]`),
        null,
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
    assert.equal(sidebarRefs.placesList.querySelector("[data-sf-pinned-path]"), null);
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
    assert.equal(sidebarRefs.pinnedList.querySelector(".sf-sidebar-pin-hint"), null);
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
    assert.equal(refs.contentHost.querySelector(".sf-list-header"), null, "grid mode must omit list header");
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
    assert.equal(container.children[0], emptyRoot, "identical empty inspector render must preserve DOM node identity");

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
        container.querySelector(".sf-inspector-title"),
        multiTitle,
        "identical multi-selection re-render must preserve title DOM identity"
    );
    assert.equal(
        container.querySelector(".sf-inspector-subtitle"),
        multiSubtitle,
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
        externalRefs.contentHost.children[0],
        foreignRoot,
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

test("menu actions guard post-await selection/popover/address races and deduplicate Windows case-folded pin renames", async () => {
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({
        mode: "system",
        pathSeparator: "\\",
        platform: "windows",
    });
    const fileEntry = createEntry({ name: "report.txt", path: "C:\\Users\\Stefan\\report.txt" });
    indexVisibleRows(state.pane, [{ depth: 0, entry: fileEntry, expanded: false }]);
    state.config.pinnedPaths = ["C:\\Users\\Stefan\\Work", "C:\\Users\\Stefan\\Docs"];
    state.places = [{ icon: "pin", id: "p1", kind: "pinned", label: "Work", path: "c:\\users\\stefan\\work" }];

    const shownMenus = [];
    let popoverOpen = false;
    /** @type {Array<(value: boolean) => void>} */
    const appResolvers = [];
    const overlays = {
        closePopover() { popoverOpen = false; },
        isModalOpen: () => false,
        isPopoverOpen: () => popoverOpen,
        showPopover() { popoverOpen = true; return { close() { popoverOpen = false; } }; },
    };
    const shell = {
        isModalOpen: () => false,
        showContextMenu(_x, _y, items) { shownMenus.push(items); },
    };
    const persisted = [];
    const menuActions = buildMenuActionHandlers({
        adapter: {
            openTerminal: async () => {},
            restoreTrashEntries: async () => {},
            revealInExplorer: async () => {},
            setExecutable: async () => {},
        },
        fileOps: {
            compressEntries: async () => {},
            copyPath: async () => {},
            createFile: async () => {},
            createFolder: async () => {},
            deletePermanently: async () => {},
            duplicateEntries: async () => {},
            emptyTrash: async () => {},
            openEntry: async () => {},
            openEntryExternally: async () => {},
            paste: async () => {},
            previewEntry() {},
            renameEntry: async () => "c:\\users\\stefan\\docs",
            trashEntries: async () => true,
        },
        handleHidePlace: async () => {},
        handleOpenInNewWindow: async () => {},
        handleTogglePin: async () => {},
        lifecycleSignal: new AbortController().signal,
        navigatePane: async () => {},
        notifyStatus() {},
        persistOption: async (key, value) => { persisted.push({ key, value }); },
        refreshAllPanes: async () => {},
        refreshPane: async () => "ok",
        refreshPlaces: async () => {},
        setShowHidden: async () => {},
        state,
        syncSelectionView() {},
    });

    const menuDeps = {
        getSelected: () => [fileEntry],
        isActiveOwner: () => true,
        lifecycleSignal: new AbortController().signal,
        overlays,
        refreshInspectorApps: () => new Promise((resolve) => appResolvers.push(resolve)),
        shell,
        state,
        syncSelectionView() {},
    };

    // 1. Selection removed before async apps resolve aborts menu.
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, { clientX: 10, clientY: 10, preventDefault() {} });
    state.pane.selection.selectedIds.clear();
    appResolvers.shift()(false);
    await Promise.resolve();
    assert.equal(shownMenus.length, 0, "deselecting entry during async refreshInspectorApps must suppress menu");

    // 2. Popover opened before async apps resolve aborts menu.
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, { clientX: 10, clientY: 10, preventDefault() {} });
    popoverOpen = true;
    appResolvers.shift()(false);
    await Promise.resolve();
    assert.equal(shownMenus.length, 0, "opening popover during async refreshInspectorApps must suppress menu");
    popoverOpen = false;

    // 3. Address bar editing opened before async apps resolve aborts menu.
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, { clientX: 10, clientY: 10, preventDefault() {} });
    state.pane.editingAddress = true;
    appResolvers.shift()(false);
    await Promise.resolve();
    assert.equal(shownMenus.length, 0, "opening address editor during async refreshInspectorApps must suppress menu");
    state.pane.editingAddress = false;

    // 4. Windows case-folded hasNormalizedPath marks place pinned in sidebar place menu.
    openPlaceContextMenuAction(menuDeps, menuActions, "c:\\users\\stefan\\work", { clientX: 5, clientY: 5, preventDefault() {} });
    assert.equal(shownMenus.length, 1);
    assert.ok(
        shownMenus[0].some((item) => item.label === "Unpin"),
        "Windows drive path case-folding must detect pinned place"
    );

    // 5. Renaming pinned place onto existing pin casing deduplicates pinnedPaths.
    menuActions.renamePlace(state.places[0]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(
        state.config.pinnedPaths,
        ["c:\\users\\stefan\\docs"],
        "syncPinnedPathMutation must deduplicate Windows case-folded colliding pin paths"
    );
    assert.equal(persisted.length, 1);
});

test("explorer actions normalize trailing slashes, serialize sort races, handle rapid collapse, guard address completion, and support per-window viewMode", async () => {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(UI_KIT);
    const paneRefs = buildPaneDom(documentObject, UI_KIT);
    state.pane.refs = paneRefs;

    const navigated = [];
    const persisted = [];
    let rebuildCount = 0;
    let refreshCalls = 0;
    /** @type {Array<() => void>} */
    const persistResolvers = [];
    /** @type {Array<(value: any) => void>} */
    const listDirResolvers = [];

    const deps = {
        adapter: {
            listDirectory: () => new Promise((resolve) => listDirResolvers.push(resolve)),
            openTerminal: async () => {},
            restoreTrashEntries: async () => {},
            revealInExplorer: async () => {},
            setExecutable: async () => {},
        },
        cancelPaneSearchJob() {},
        documentObject,
        fileOps: {
            compressEntries: async () => {},
            copyPath: async () => {},
            createFile: async () => {},
            createFolder: async () => {},
            deletePermanently: async () => {},
            duplicateEntries: async () => {},
            emptyTrash: async () => {},
            openEntry: async () => {},
            openEntryExternally: async () => {},
            paste: async () => {},
            previewEntry() {},
            renameEntry: async () => null,
            runRedo: async () => {},
            runUndo: async () => {},
            trashEntries: async () => true,
        },
        getSelected: () => [],
        handleHidePlace: async () => {},
        handleOpenInNewWindow: async () => {},
        handleTogglePin: async () => {},
        isActiveOwner: () => true,
        lifecycleSignal: new AbortController().signal,
        navigateHistory: async () => {},
        navigatePane: async (loc) => { navigated.push({ loc }); },
        notifyStatus() {},
        overlays: { closePopover() {}, isModalOpen: () => false, isPopoverOpen: () => false, showPopover() {}, showShortcutsModal() {} },
        persistOption: (key, value) => {
            persisted.push({ key, value });
            return new Promise((resolve) => persistResolvers.push(resolve));
        },
        rebuildAllRows() { rebuildCount += 1; },
        refreshAllPanes: async () => {},
        refreshInspectorApps: async () => false,
        refreshPane: async () => { refreshCalls += 1; return "error"; },
        refreshPlaces: async () => {},
        renderPaneOnly() {},
        resolveViewMode: () => getExplorerViewState(state.navigation).viewMode || state.config.viewMode,
        schedulePaneSearch() {},
        shell: { isModalOpen: () => false, showContextMenu() {} },
        state,
        syncAllViews() {},
        syncSelectionView() {},
    };
    const { actions } = buildExplorerActions(deps);

    // 1. Vault mode strips single trailing slash from Tab-completed directory path, rejects "/" and "//".
    state.capabilities = createCapabilities({ homeLabel: "Vault", homePath: "", mode: "vault", pathSeparator: "/" });
    state.pane.editingAddress = true;
    actions.commitAddressBar("notes/");
    assert.equal(navigated.at(-1)?.loc.data.path, "notes", "Vault address commit must strip single trailing slash");

    const navCountBeforeInvalid = navigated.length;
    state.pane.editingAddress = true;
    actions.commitAddressBar("/");
    state.pane.editingAddress = true;
    actions.commitAddressBar("notes//");
    assert.equal(navigated.length, navCountBeforeInvalid, "Vault address commit must reject '/' and 'notes//'");

    // 2. System mode strips trailing non-root separators while preserving '/' and 'C:\\'.
    state.capabilities = createCapabilities({ homeLabel: "~", homePath: "/home/stefan", mode: "system", pathSeparator: "/" });
    state.pane.editingAddress = true;
    actions.commitAddressBar("/home/stefan/notes/");
    assert.equal(navigated.at(-1)?.loc.data.path, "/home/stefan/notes");
    state.pane.editingAddress = true;
    actions.commitAddressBar("/");
    assert.equal(navigated.at(-1)?.loc.data.path, "/");
    state.pane.editingAddress = true;
    actions.commitAddressBar("C:\\");
    assert.equal(navigated.at(-1)?.loc.data.path, "C:\\");
    state.pane.editingAddress = true;
    actions.commitAddressBar("C:\\Users\\Stefan\\");
    assert.equal(navigated.at(-1)?.loc.data.path, "C:\\Users\\Stefan");

    // 3. Concurrent sort persistence race drops stale epoch before second persistOption and rebuild.
    const firstSort = actions.setSortBy("size");
    const secondSort = actions.setSortBy("name");
    assert.equal(persisted.length, 2);
    // Resolve secondSort's sort_by, then its sort_direction, then stale firstSort's sort_by.
    persistResolvers[1]();
    await Promise.resolve();
    assert.equal(persisted.length, 3);
    assert.equal(persisted[2].key, "sort_direction");
    assert.equal(persisted[2].value, "asc");
    persistResolvers[2]();
    await secondSort;
    assert.equal(rebuildCount, 1);
    persistResolvers[0]();
    await firstSort;
    assert.equal(persisted.length, 3, "stale sort persistence must bail before writing stale sort_direction");
    assert.equal(rebuildCount, 1, "stale sort persistence must not trigger extra rebuildAllRows");

    // 4. Rapid Shift+ArrowLeft collapses parent on second call using live viewState.expandedDirs.
    const viewState = getExplorerViewState(state.navigation);
    viewState.expandedDirs.add("/home/stefan/parent");
    viewState.expandedDirs.add("/home/stefan/parent/child");
    const childDir = createEntry({ isDir: true, name: "child", path: "/home/stefan/parent/child" });
    indexVisibleRows(state.pane, [{ depth: 1, entry: childDir, expanded: true }]);
    state.pane.selection.cursorId = childDir.path;
    actions.collapseTreeFolderOrParent();
    assert.equal(viewState.expandedDirs.has(childDir.path), false);
    actions.collapseTreeFolderOrParent();
    assert.equal(viewState.expandedDirs.has("/home/stefan/parent"), false, "second rapid Shift+ArrowLeft must collapse parent");
    assert.equal(viewState.expandedDirs.has(childDir.path), false, "second rapid Shift+ArrowLeft must not re-expand child");

    // 5. completeAddressBar aborts if addressInput.value drifted during await.
    const epochBeforeOpen = state.entryMenuEpoch;
    actions.openAddressEditor();
    assert.equal(state.entryMenuEpoch, epochBeforeOpen + 1, "openAddressEditor must increment entryMenuEpoch");
    paneRefs.addressInput.value = "/home/stefan/pr";
    const completionPromise = actions.completeAddressBar("/home/stefan/pr");
    paneRefs.addressInput.value = "/home/stefan/other";
    listDirResolvers.shift()({ entries: [createEntry({ isDir: true, name: "projects", path: "/home/stefan/projects" })] });
    await completionPromise;
    assert.equal(paneRefs.addressInput.value, "/home/stefan/other", "drifted input value must not be overwritten after await");

    // 6. setViewMode updates per-window override and global config.viewMode cleanly.
    state.config.viewMode = "list";
    const viewModePromise = actions.setViewMode("grid", false);
    persistResolvers.pop()();
    await viewModePromise;
    assert.equal(state.config.viewMode, "grid");
    const overridePromise = actions.setViewMode("list", true);
    await overridePromise;
    assert.equal(state.config.viewMode, "grid", "per-window viewMode override must not mutate global default");
    assert.equal(getExplorerViewState(state.navigation).viewMode, "list");

    // 7. toggleSearch closing with non-empty query updates DOM before refreshPane (even if refresh errors).
    viewState.searchOpen = true;
    viewState.searchQuery = "notes";
    paneRefs.searchBar.hidden = false;
    paneRefs.searchInput.value = "notes";
    paneRefs.searchToggleButton.classList.add("sf-icon-btn-active");
    const refreshBefore = refreshCalls;
    actions.toggleSearch(false);
    assert.equal(paneRefs.searchBar.hidden, true, "closing search must hide searchBar before refreshPane");
    assert.equal(paneRefs.searchInput.value, "", "closing search must clear searchInput before refreshPane");
    assert.equal(paneRefs.searchToggleButton.getAttribute("aria-pressed"), "false");
    assert.equal(refreshCalls, refreshBefore + 1);

    // 8. commitPaneSelection increments state.entryMenuEpoch.
    const epochBeforeSelect = state.entryMenuEpoch;
    actions.selectAllInPane();
    assert.equal(state.entryMenuEpoch, epochBeforeSelect + 1);
});

test("shortcuts reset type-ahead on shortcuts, clicks, and refreshEpoch changes and expand cursor-focused folder on Shift+ArrowRight", () => {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities();
    const alphaFile = createEntry({ name: "alpha.txt", path: "/home/stefan/alpha.txt" });
    const betaDir = createEntry({ isDir: true, name: "beta", path: "/home/stefan/beta" });
    const notebookFile = createEntry({ name: "notebook.md", path: "/home/stefan/notebook.md" });
    const omegaFile = createEntry({ name: "omega.txt", path: "/home/stefan/omega.txt" });
    indexVisibleRows(state.pane, [
        { depth: 0, entry: alphaFile, expanded: false },
        { depth: 0, entry: betaDir, expanded: false },
        { depth: 0, entry: notebookFile, expanded: false },
        { depth: 0, entry: omegaFile, expanded: false },
    ]);

    const expandedTargets = [];
    const typeaheadSelected = [];
    const manager = createExplorerShortcutManager({
        controller: /** @type {any} */ ({
            actions: {
                collapseTreeFolderOrParent() {},
                expandTreeFolder(entry) { expandedTargets.push(entry?.path ?? null); },
                menuActions: {},
                moveSelection(delta) {
                    UI_KIT.selection.moveCursor(state.pane.selection, state.pane.visibleRowIds, delta, { extend: false });
                },
                selectByTypeahead(matchedPath) {
                    typeaheadSelected.push(matchedPath);
                    UI_KIT.selection.selectSingle(state.pane.selection, matchedPath);
                },
            },
            isActiveOwner: () => true,
        }),
        documentObject,
        overlays: /** @type {any} */ ({ isModalOpen: () => false, isPopoverOpen: () => false }),
        shell: /** @type {any} */ ({ isContextMenuOpen: () => false, isModalOpen: () => false }),
        state,
    });

    // 1. Shortcut keydown resets type-ahead buffer so 'n' -> ArrowDown -> 'o' matches omega.txt, not 'no'.
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "n", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(typeaheadSelected.at(-1), notebookFile.path);
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "o", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(typeaheadSelected.at(-1), omegaFile.path, "ArrowDown must reset type-ahead buffer");

    // 2. External click changing cursorId resets type-ahead buffer.
    manager.resetTypeahead();
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "n", preventDefault() {}, stopPropagation() {} })), true);
    UI_KIT.selection.selectSingle(state.pane.selection, alphaFile.path);
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "o", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(typeaheadSelected.at(-1), omegaFile.path, "external cursor change must reset type-ahead buffer");

    // 3. refreshEpoch bump resets type-ahead scope even if cursorId is unchanged.
    manager.resetTypeahead();
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "n", preventDefault() {}, stopPropagation() {} })), true);
    state.pane.refreshEpoch += 1;
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "o", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(typeaheadSelected.at(-1), omegaFile.path, "refreshEpoch change must reset type-ahead scope");

    // 4. Shift+ArrowRight expands cursor-focused folder even when selection is on a different item (Ctrl+ArrowDown).
    UI_KIT.selection.selectSingle(state.pane.selection, alphaFile.path);
    state.pane.selection.cursorId = betaDir.path;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ArrowRight", preventDefault() {}, shiftKey: true, stopPropagation() {} })),
        true
    );
    assert.deepEqual(expandedTargets, [betaDir.path], "Shift+ArrowRight must expand cursor-focused folder");

    // 5. Removed split/tab shortcuts (Tab, F5, F6, Ctrl+\, Ctrl+T, Ctrl+W) are no longer handled.
    for (const removed of [
        { key: "Tab" },
        { key: "F5" },
        { key: "F6" },
        { ctrlKey: true, key: "\\" },
        { ctrlKey: true, key: "t" },
        { ctrlKey: true, key: "w" },
    ]) {
        assert.equal(
            manager.handleKeyDown(/** @type {any} */ ({ preventDefault() {}, stopPropagation() {}, ...removed })),
            false,
            `removed shortcut ${JSON.stringify(removed)} must not be handled`
        );
    }
    manager.resetTypeahead();
});

test("Shift+F10 and ContextMenu open entry or empty-pane context menus with clamped virtualized anchors and strict guards", () => {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({ homeLabel: "~", homePath: "/home/stefan", mode: "system" });
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "~");

    const paneRefs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(paneRefs.root);
    state.pane.refs = paneRefs;
    paneRefs.body.setBoundingRect({ bottom: 420, height: 320, left: 40, right: 640, top: 100, width: 600 });

    const quoteFile = createEntry({ name: 'report "2026" \\ [1].txt', path: '/home/stefan/report "2026" \\ [1].txt' });
    const folderEntry = createEntry({ isDir: true, name: "projects", path: "/home/stefan/projects" });
    const rows = [
        { depth: 0, entry: quoteFile, expanded: false },
        { depth: 0, entry: folderEntry, expanded: false },
    ];
    indexVisibleRows(state.pane, rows);
    renderPane(documentObject, UI_KIT, paneRefs, {
        canGoBack: false,
        canGoForward: false,
        canGoUp: true,
        capabilities: state.capabilities,
        cursorId: quoteFile.path,
        cutPaths: EMPTY_STRING_SET,
        editingAddress: false,
        location: state.navigation.location,
        searchOpen: false,
        searchQuery: "",
        selectedIds: new Set([quoteFile.path]),
        truncated: false,
        viewMode: "list",
        visibleRows: rows,
    });

    const quoteNode = getPaneEntryElement(paneRefs, quoteFile.path);
    const folderNode = getPaneEntryElement(paneRefs, folderEntry.path);
    assert.equal(getPaneEntryElement(/** @type {any} */ ({}), quoteFile.path) === null, true, "partial refs without contentHost must return null safely");
    assert.ok(quoteNode !== null, "getPaneEntryElement must resolve filenames with quotes, backslashes, and brackets");
    assert.ok(folderNode !== null, "getPaneEntryElement must resolve folder rows in O(1)");
    quoteNode.setBoundingRect({ bottom: 212, height: 32, left: 52, right: 620, top: 180, width: 568 });
    folderNode.setBoundingRect({ bottom: 520, height: 32, left: 52, right: 620, top: 488, width: 568 });

    const layoutOrder = [];
    const originalScrollIntoView = quoteNode.scrollIntoView?.bind(quoteNode);
    quoteNode.scrollIntoView = (scrollOptions) => {
        layoutOrder.push("scroll");
        return originalScrollIntoView?.(scrollOptions);
    };
    const originalUiDom = state.ui.dom;
    state.ui = /** @type {any} */ ({
        ...state.ui,
        dom: {
            ...originalUiDom,
            readBoundingRect(element) {
                layoutOrder.push("read");
                return originalUiDom.readBoundingRect(element);
            },
        },
    });

    const entryMenuCalls = [];
    const emptyMenuCalls = [];
    const typeaheadSelected = [];
    let modalOpen = false;
    let popoverOpen = false;
    let contextMenuOpen = false;

    const manager = createExplorerShortcutManager({
        contextMenu: /** @type {any} */ ({ isOpen: () => contextMenuOpen }),
        controller: /** @type {any} */ ({
            actions: {
                menuActions: {},
                openEmptyContextMenu(anchorEvent) {
                    anchorEvent?.preventDefault?.();
                    emptyMenuCalls.push({ clientX: anchorEvent?.clientX, clientY: anchorEvent?.clientY });
                },
                openEntryContextMenu(entryPath, anchorEvent) {
                    anchorEvent?.preventDefault?.();
                    entryMenuCalls.push({ clientX: anchorEvent?.clientX, clientY: anchorEvent?.clientY, entryPath });
                },
                selectByTypeahead(matchedPath) {
                    typeaheadSelected.push(matchedPath);
                    UI_KIT.selection.selectSingle(state.pane.selection, matchedPath);
                },
            },
            isActiveOwner: () => true,
        }),
        documentObject,
        overlays: /** @type {any} */ ({ isModalOpen: () => modalOpen, isPopoverOpen: () => popoverOpen }),
        shell: /** @type {any} */ ({ isContextMenuOpen: () => false, isModalOpen: () => false }),
        state,
    });

    // 1. Shift+F10 opens context menu for focused entry anchored near its rect and resets type-ahead.
    UI_KIT.selection.selectSingle(state.pane.selection, quoteFile.path);
    assert.equal(manager.handleKeyDown(/** @type {any} */ ({ key: "r", preventDefault() {}, stopPropagation() {} })), true);
    assert.equal(typeaheadSelected.at(-1), quoteFile.path);
    let prevented = false;
    assert.equal(
        manager.handleKeyDown(
            /** @type {any} */ ({
                key: "F10",
                preventDefault() { prevented = true; },
                shiftKey: true,
                stopPropagation() {},
            })
        ),
        true
    );
    assert.equal(prevented, true);
    assert.deepEqual(entryMenuCalls, [{ clientX: 100, clientY: 212, entryPath: quoteFile.path }]);
    assert.deepEqual(
        layoutOrder,
        ["scroll", "read", "read"],
        "resolveKeyboardContextMenuAnchor must scroll before batching layout reads"
    );

    // 2. ContextMenu key targets cursor-focused unselected entry and clamps anchor into pane scroll viewport.
    state.pane.selection.cursorId = folderEntry.path;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ContextMenu", preventDefault() {}, stopPropagation() {} })),
        true
    );
    assert.deepEqual(entryMenuCalls.at(-1), { clientX: 100, clientY: 412, entryPath: folderEntry.path });

    // 3. Stale non-visible cursor falls back to primary selected entry.
    state.pane.selection.cursorId = "/home/stefan/deleted.txt";
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ContextMenu", preventDefault() {}, stopPropagation() {} })),
        true
    );
    assert.equal(entryMenuCalls.at(-1)?.entryPath, quoteFile.path);

    // 4. Plain F10 without Shift must NOT trigger the context menu.
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: false, stopPropagation() {} })),
        false
    );

    // 5. No focused or selected entry falls back to empty-pane context menu anchored inside pane body.
    UI_KIT.selection.clearSelection(state.pane.selection);
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: true, stopPropagation() {} })),
        true
    );
    assert.deepEqual(emptyMenuCalls, [{ clientX: 56, clientY: 116 }]);

    // 6. Guards block editable targets, interactive controls, address editing, modals, popovers, and open menus.
    UI_KIT.selection.selectSingle(state.pane.selection, quoteFile.path);
    const toolbarButton = paneRefs.backButton;
    const inputElement = paneRefs.searchInput;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: true, stopPropagation() {}, target: toolbarButton })),
        false,
        "Shift+F10 on a focused toolbar button must not be intercepted"
    );
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ContextMenu", preventDefault() {}, stopPropagation() {}, target: inputElement })),
        false,
        "ContextMenu inside an input must not be intercepted"
    );

    state.pane.editingAddress = true;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: true, stopPropagation() {} })),
        false,
        "Shift+F10 while editingAddress is true must not open context menu"
    );
    state.pane.editingAddress = false;

    modalOpen = true;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ContextMenu", preventDefault() {}, stopPropagation() {} })),
        false
    );
    modalOpen = false;

    popoverOpen = true;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: true, stopPropagation() {} })),
        false
    );
    popoverOpen = false;

    contextMenuOpen = true;
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "ContextMenu", preventDefault() {}, stopPropagation() {} })),
        false
    );
    contextMenuOpen = false;

    // 7. Virtualized list (>200 rows): off-screen focused entry is scrolled into view & mounted before anchor measurement.
    const virtualCount = VIRTUALIZE_THRESHOLD + 40;
    const virtualRows = Array.from({ length: virtualCount }, (_unused, index) => ({
        depth: 0,
        entry: createEntry({ name: `item-${String(index).padStart(3, "0")}.txt`, path: `/home/stefan/item-${index}.txt` }),
        expanded: false,
    }));
    indexVisibleRows(state.pane, virtualRows);
    paneRefs.body.clientHeight = 320;
    paneRefs.body.scrollTop = 0;
    renderPane(documentObject, UI_KIT, paneRefs, {
        canGoBack: false,
        canGoForward: false,
        canGoUp: true,
        capabilities: state.capabilities,
        cursorId: virtualRows[virtualCount - 1].entry.path,
        cutPaths: EMPTY_STRING_SET,
        editingAddress: false,
        location: state.navigation.location,
        searchOpen: false,
        searchQuery: "",
        selectedIds: new Set([virtualRows[virtualCount - 1].entry.path]),
        truncated: false,
        viewMode: "list",
        visibleRows: virtualRows,
    });
    const lastPath = virtualRows[virtualCount - 1].entry.path;
    assert.equal(getPaneEntryElement(paneRefs, lastPath) === null, true, "last virtual row starts unmounted at scrollTop=0");
    UI_KIT.selection.selectSingle(state.pane.selection, lastPath);
    assert.equal(
        manager.handleKeyDown(/** @type {any} */ ({ key: "F10", preventDefault() {}, shiftKey: true, stopPropagation() {} })),
        true
    );
    assert.equal(
        getPaneEntryElement(paneRefs, lastPath) !== null,
        true,
        "Shift+F10 must scroll and mount an off-screen virtualized focused row before opening the menu"
    );
    assert.equal(entryMenuCalls.at(-1)?.entryPath, lastPath);

    // 8. openEmptyContextMenuAction respects popover/address-editing guards and tolerates missing preventDefault/non-finite coords.
    const shownEmpty = [];
    const emptyDeps = {
        contextMenu: { show: (anchor, items) => shownEmpty.push({ anchor, count: items.length }) },
        isActiveOwner: () => true,
        overlays: { isModalOpen: () => false, isPopoverOpen: () => true },
        shell: { isModalOpen: () => false },
        state,
    };
    openEmptyContextMenuAction(/** @type {any} */ (emptyDeps), /** @type {any} */ ({}), /** @type {any} */ ({ clientX: 20, clientY: 30 }));
    assert.equal(shownEmpty.length, 0, "openEmptyContextMenuAction must bail when a popover is open");
    emptyDeps.overlays.isPopoverOpen = () => false;
    state.pane.editingAddress = true;
    openEmptyContextMenuAction(/** @type {any} */ (emptyDeps), /** @type {any} */ ({}), /** @type {any} */ ({ clientX: 20, clientY: 30 }));
    assert.equal(shownEmpty.length, 0, "openEmptyContextMenuAction must bail while editingAddress is true");
    state.pane.editingAddress = false;
    openEmptyContextMenuAction(/** @type {any} */ (emptyDeps), /** @type {any} */ ({}), /** @type {any} */ ({ clientX: Number.NaN, clientY: Number.POSITIVE_INFINITY }));
    assert.equal(shownEmpty.length, 1);
    assert.deepEqual(shownEmpty[0].anchor, { clientX: 0, clientY: 0 });

    disposePaneVirtualizer(paneRefs.contentHost);
    manager.resetTypeahead();
});

test("interactions wire pin-reorder indicators, guard pinned hits and caps, clip overflowing sidebar, track marquee scroll, and handle breadcrumb Text targets", () => {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({ mode: "system", pathSeparator: "\\", platform: "windows" });

    const leftRefs = buildLeftPanelDom(documentObject, UI_KIT);
    documentObject.body.appendChild(leftRefs.root);
    state.leftRefs = leftRefs;
    state.config.pinnedPaths = ["C:\\Users\\Stefan\\Alpha", "C:\\Users\\Stefan\\Beta"];
    renderLeftSidebar(documentObject, UI_KIT, leftRefs, {
        activeLocation: { kind: "directory", path: "C:\\Users\\Stefan", title: "Stefan" },
        capabilities: state.capabilities,
        places: [
            { icon: "pin", id: "p-a", kind: "pinned", label: "Alpha", path: "C:\\Users\\Stefan\\Alpha" },
            { icon: "pin", id: "p-b", kind: "pinned", label: "Beta", path: "C:\\Users\\Stefan\\Beta" },
        ],
    });
    const alphaPin = leftRefs.pinnedList.querySelector('[data-sf-pinned-path="C:\\Users\\Stefan\\Alpha"]');
    const betaPin = leftRefs.pinnedList.querySelector('[data-sf-pinned-path="C:\\Users\\Stefan\\Beta"]');
    assert.ok(alphaPin && betaPin);
    leftRefs.root.setBoundingRect({ bottom: 200, height: 200, left: 0, right: 180, top: 0, width: 180 });
    leftRefs.pinnedHeading.setBoundingRect({ bottom: 40, height: 20, left: 0, right: 180, top: 20, width: 180 });
    leftRefs.pinnedList.setBoundingRect({ bottom: 160, height: 120, left: 0, right: 180, top: 40, width: 180 });
    alphaPin.setBoundingRect({ bottom: 70, height: 30, left: 0, right: 180, top: 40, width: 180 });
    betaPin.setBoundingRect({ bottom: 100, height: 30, left: 0, right: 180, top: 70, width: 180 });
    const trashNode = leftRefs.viewsList.querySelector("[data-sf-drop-trash]");
    trashNode?.setBoundingRect({ bottom: 196, height: 28, left: 0, right: 180, top: 168, width: 180 });

    // 1. Pin reorder sets before/after classes, ignores Windows case-folded self, and clears cleanly.
    const pinSession = { items: ["c:\\users\\stefan\\alpha"], mode: "move", sourceZone: "sidebar-pins" };
    assert.equal(resolveExplorerDropTarget(state, 50, 50, pinSession)?.target ?? null, null, "case-folded self pin must be ignored");
    const beforeMatch = resolveExplorerDropTarget(state, 50, 75, pinSession);
    assert.equal(beforeMatch?.target.position, "before");
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-before"), true);
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-after"), false);

    const afterMatch = resolveExplorerDropTarget(state, 50, 95, pinSession);
    assert.equal(afterMatch?.target.position, "after");
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-before"), false);
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-after"), true);

    // Moving off reorder targets clears indicator automatically.
    assert.equal(resolveExplorerDropTarget(state, 50, 50, pinSession)?.target ?? null, null);
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-after"), false);

    // Re-apply and verify explicit clearPinnedReorderIndicator export.
    resolveExplorerDropTarget(state, 50, 95, pinSession);
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-after"), true);
    clearPinnedReorderIndicator(leftRefs);
    assert.equal(betaPin.classList.contains("sf-sidebar-item-drop-after"), false);

    // 2. Overflowing sidebar clips pointer outside leftRefs.root rect.
    leftRefs.root.scrollHeight = 500;
    leftRefs.root.clientHeight = 200;
    betaPin.setBoundingRect({ bottom: 260, height: 30, left: 0, right: 180, top: 230, width: 180 });
    assert.equal(resolveExplorerDropTarget(state, 50, 240, pinSession)?.target ?? null, null, "overflowing sidebar must clip scrolled-off pin");
    leftRefs.root.scrollHeight = 200;
    betaPin.setBoundingRect({ bottom: 100, height: 30, left: 0, right: 180, top: 70, width: 180 });

    // 3. Dragging already-pinned folder onto pinnedList rejects pin; hitting existing pinned button does not fall through.
    const alphaDir = createEntry({ isDir: true, name: "Alpha", path: "c:\\users\\stefan\\alpha" });
    const gammaDir = createEntry({ isDir: true, name: "Gamma", path: "C:\\Users\\Stefan\\Gamma" });
    const subFile = createEntry({ name: "doc.txt", path: "C:\\Users\\Stefan\\Alpha\\doc.txt" });
    indexVisibleRows(state.pane, [
        { depth: 0, entry: alphaDir, expanded: false },
        { depth: 0, entry: gammaDir, expanded: false },
        { depth: 0, entry: subFile, expanded: false },
    ]);
    assert.equal(
        resolveExplorerDropTarget(state, 50, 30, { items: [alphaDir.path], mode: "move", sourceZone: "main" })?.target ?? null,
        null,
        "already-pinned Windows case-folded folder must not offer Pin folder"
    );
    // Moving subFile onto its own parent Alpha (different case) must be rejected as no-op move.
    assert.equal(
        resolveExplorerDropTarget(state, 50, 50, { items: [subFile.path], mode: "move", sourceZone: "main" })?.target ?? null,
        null,
        "case-folded move into own parent must be rejected"
    );
    // Dragging unpinned Gamma onto Alpha when canWrite=false must NOT fall through to pinnedList Pin folder.
    state.capabilities.canWrite = false;
    assert.equal(
        resolveExplorerDropTarget(state, 50, 50, { items: [gammaDir.path], mode: "move", sourceZone: "main" })?.target ?? null,
        null,
        "rejected drop onto existing pinned button must not fall through to outer pinnedList pin zone"
    );
    assert.equal(
        resolveExplorerDropTarget(state, 50, 140, { items: [gammaDir.path], mode: "move", sourceZone: "main" })?.target.kind,
        "pin",
        "empty space in pinnedList still allows pinning an unpinned folder"
    );
    state.config.pinnedPaths = Array.from({ length: 64 }, (_unused, index) => `C:\\Pins\\Dir${index}`);
    assert.equal(
        resolveExplorerDropTarget(state, 50, 140, { items: [gammaDir.path], mode: "move", sourceZone: "main" })?.target ?? null,
        null,
        "64 pinnedPaths cap must disable Pin folder drop zone"
    );

    // 4. Breadcrumb Text node click navigates instead of opening address editor; marquee tracks body scroll, blocks cleanly, and bumps menu epoch.
    const paneRefs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(paneRefs.root);
    const crumbButton = documentObject.createElement("button");
    crumbButton.setAttribute("data-sf-crumb-path", "C:\\Users\\Stefan");
    const crumbText = documentObject.createTextNode("Stefan");
    crumbButton.appendChild(crumbText);
    paneRefs.breadcrumbs.appendChild(crumbButton);

    const navPaths = [];
    let openedEditor = 0;
    let openedNewWindow = 0;
    let blocked = false;
    const abortController = new AbortController();
    bindPaneInteractions({
        controller: /** @type {any} */ ({
            actions: {
                cancelAddressEditor() {},
                clearSelection() {},
                commitAddressBar() {},
                goBack() {},
                goForward() {},
                goUp() {},
                menuActions: { createFolder() {}, emptyTrash() {}, openEntry() {} },
                navigatePath(targetPath) { navPaths.push(targetPath); },
                openAddressEditor() { openedEditor += 1; },
                openEmptyContextMenu() {},
                openEntryContextMenu() {},
                openNewWindow() { openedNewWindow += 1; },
                setInspectorSelectedApp() {},
                setSearchQuery() {},
                toggleExpandFolder() {},
                toggleSearch() {},
            },
            isInteractionBlocked: () => blocked,
            refreshInspectorApps: async () => false,
            syncSelectionView() {},
        }),
        documentObject,
        dragController: /** @type {any} */ ({ beginDrag() {}, shouldSuppressClick: () => false }),
        globalObject: {},
        refs: paneRefs,
        signal: abortController.signal,
        state,
    });

    paneRefs.newWindowButton.click();
    assert.equal(openedNewWindow, 1, "New Files window toolbar button must invoke actions.openNewWindow");
    assert.equal(paneRefs.root.querySelector(".sf-tabbar"), null, "pane DOM must not render a tab bar");
    assert.equal(paneRefs.root.querySelector("[data-sf-toggle-split]"), null, "pane DOM must not render a split button");

    paneRefs.breadcrumbs.dispatchEvent({ target: crumbText, type: "click" });
    assert.deepEqual(navPaths, ["C:\\Users\\Stefan"], "clicking breadcrumb Text node must navigate");
    assert.equal(openedEditor, 0, "clicking breadcrumb Text node must not open address editor");

    // Marquee reads pane body scrollTop, bumps entryMenuEpoch once, and aborts when blocked.
    paneRefs.body.setBoundingRect({ bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 });
    const listRoot = documentObject.createElement("div");
    listRoot.className = "sf-list-view";
    listRoot.setBoundingRect({ bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 });
    const rowNode = documentObject.createElement("div");
    rowNode.setAttribute("data-sf-entry-path", alphaDir.path);
    rowNode.setBoundingRect({ bottom: 100, height: 30, left: 10, right: 190, top: 70, width: 180 });
    listRoot.appendChild(rowNode);
    paneRefs.contentHost.replaceChildren(listRoot);

    const epochBeforeMarquee = state.entryMenuEpoch;
    paneRefs.contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 10, pointerId: 7, target: listRoot, type: "pointerdown" });
    documentObject.dispatchEvent({ clientX: 50, clientY: 80, pointerId: 7, type: "pointermove" });
    assert.equal(state.entryMenuEpoch, epochBeforeMarquee + 1, "marquee activation must increment entryMenuEpoch once");
    assert.equal(state.pane.selection.selectedIds.has(alphaDir.path), true);

    // Scrolling pane body invalidates cachedItemRects and reflects moved row rect.
    paneRefs.body.scrollTop = 100;
    rowNode.setBoundingRect({ bottom: 260, height: 30, left: 10, right: 190, top: 230, width: 180 });
    documentObject.dispatchEvent({ clientX: 55, clientY: 85, pointerId: 7, type: "pointermove" });
    assert.equal(state.entryMenuEpoch, epochBeforeMarquee + 1, "subsequent marquee pointermove must not re-bump epoch");
    assert.equal(state.pane.selection.selectedIds.has(alphaDir.path), false, "body scroll must invalidate cachedItemRects");

    // Blocking interaction during active marquee aborts and hides marqueeBox.
    blocked = true;
    documentObject.dispatchEvent({ clientX: 60, clientY: 90, pointerId: 7, type: "pointermove" });
    assert.equal(paneRefs.marqueeBox.hidden, true, "blocked interaction during marquee must clean up and hide marqueeBox");
    abortController.abort();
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
            thumbnails: {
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
                    const url = `blob:view-${requests.length}`;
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
            },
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
    assert.ok(gifImg?.src.startsWith("blob:view-"));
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
    assert.ok(gifTileImg?.src.startsWith("blob:view-"));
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
    assert.ok(detailImg?.src.startsWith("blob:view-"));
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
            thumbnails: {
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
                        url: "blob:cover-thumb",
                        width: 256,
                    };
                },
            },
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
    assert.equal(coverImg?.src, "blob:cover-thumb");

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

test("virtualized window slice diffing reuses surviving DOM nodes, preserves focus and thumbnails, calls unregisterSlot, and respects trimMemory", async () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(refs.root);
    refs.body.clientWidth = 680;
    refs.body.clientHeight = 360;

    /** @type {Array<{ callback: Function, disconnected: boolean, observed: Set<Element> }>} */
    const intersectionObservers = [];
    /** @type {Array<Function>} */
    const resizeCallbacks = [];
    class MockIntersectionObserver {
        constructor(callback) {
            this.callback = callback;
            this.disconnected = false;
            this.observed = new Set();
            intersectionObservers.push(this);
        }
        observe(target) {
            this.observed.add(target);
        }
        unobserve(target) {
            this.observed.delete(target);
        }
        disconnect() {
            this.disconnected = true;
            this.observed.clear();
        }
    }
    class MockResizeObserver {
        constructor(callback) {
            resizeCallbacks.push(callback);
        }
        observe() {}
        disconnect() {}
    }

    const requests = [];
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: {
                async request(options) {
                    requests.push(options.target.path);
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${requests.length}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 128,
                        sourceWidth: 128,
                        status: "ready",
                        url: `blob:virt-${requests.length}`,
                        width: 64,
                    };
                },
            },
        }),
        globalObject: { IntersectionObserver: MockIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
    });

    const rows = [];
    for (let index = 0; index < VIRTUALIZE_THRESHOLD + 120; index += 1) {
        const padded = String(index).padStart(3, "0");
        const isDir = index === 8;
        const entry = createEntry({
            extension: isDir ? "" : "png",
            isDir,
            name: isDir ? `folder-${padded}` : `photo-${padded}.png`,
            path: isDir ? `/home/stefan/folder-${padded}` : `/home/stefan/photo-${padded}.png`,
            sizeBytes: isDir ? 0 : 1024 + index,
        });
        rows.push({ depth: 0, entry, expanded: false });
    }

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            globalObject: {
                IntersectionObserver: MockIntersectionObserver,
                ResizeObserver: MockResizeObserver,
            },
            thumbnailService,
            viewMode: "list",
            visibleRows: rows,
        })
    );

    const itemsContainer = refs.contentHost.querySelector('[data-sf-items-container="main"]');
    assert.ok(itemsContainer, "virtualized items container must exist");

    // Equip itemsContainer with real DOM insertBefore / firstChild to verify zero replaceChildren on incremental scroll.
    let replaceChildrenCalls = 0;
    const originalReplaceChildren = itemsContainer.replaceChildren.bind(itemsContainer);
    itemsContainer.replaceChildren = (...nodes) => {
        replaceChildrenCalls += 1;
        return originalReplaceChildren(...nodes);
    };
    Object.defineProperty(itemsContainer, "firstChild", {
        configurable: true,
        get() {
            return itemsContainer.childNodes[0] ?? null;
        },
    });
    itemsContainer.insertBefore = (node, referenceNode) => {
        if (node.nodeType === 11) {
            for (const nested of [...node.childNodes]) {
                itemsContainer.insertBefore(nested, referenceNode);
            }
            return node;
        }
        if (node.parentNode) {
            node.parentNode.removeChild(node);
        }
        if (referenceNode === null || referenceNode === undefined) {
            node.parentNode = itemsContainer;
            itemsContainer.childNodes.push(node);
            return node;
        }
        const refIndex = itemsContainer.childNodes.indexOf(referenceNode);
        node.parentNode = itemsContainer;
        if (refIndex < 0) {
            itemsContainer.childNodes.push(node);
        } else {
            itemsContainer.childNodes.splice(refIndex, 0, node);
        }
        return node;
    };

    assert.equal(intersectionObservers.length, 1, "initial virtualized mount must create one persistent IntersectionObserver");
    const survivingFolderNode = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[8].entry.path}"]`);
    const survivingPhotoNode = refs.contentHost.querySelector(`[data-sf-entry-path="${rows[10].entry.path}"]`);
    const bottomSpacerBefore = refs.contentHost.querySelector("[data-sf-virtual-bottom]");
    assert.ok(survivingFolderNode && survivingPhotoNode && bottomSpacerBefore);

    // Focus inline chevron button and add dragging class on surviving nodes.
    const chevronButton = survivingFolderNode.querySelector(".sf-chevron-btn");
    assert.ok(chevronButton);
    chevronButton.focus();
    survivingPhotoNode.classList.add("sf-item-dragging");

    // Trigger intersection on row 10 thumbnail so it reaches ready state before scrolling.
    const row10Thumb = survivingPhotoNode.querySelector(".sf-row-thumb-slot");
    assert.ok(row10Thumb);
    intersectionObservers[0].callback([{ isIntersecting: true, target: row10Thumb }]);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(row10Thumb.getAttribute("data-sf-thumb-state"), "ready");
    const requestCountBeforeScroll = requests.length;

    // Scroll down by 4 rows (overlapping window).
    refs.body.scrollTop = LIST_HEADER_HEIGHT_PX + 10 * LIST_ROW_HEIGHT_PX;
    refs.body.dispatchEvent({ type: "scroll" });

    assert.equal(replaceChildrenCalls, 0, "incremental virtualized scroll with insertBefore must never call replaceChildren");
    assert.equal(intersectionObservers.length, 1, "overlapping scroll must reuse persistent IntersectionObserver");
    assert.equal(intersectionObservers[0].disconnected, false, "persistent IntersectionObserver must stay connected");
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[8].entry.path}"]`) === survivingFolderNode,
        true,
        "surviving folder row DOM node must be reused in place"
    );
    assert.equal(
        documentObject.activeElement === chevronButton,
        true,
        "inline chevron button focus must survive overlapping virtualized scroll"
    );
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[10].entry.path}"]`) === survivingPhotoNode,
        true,
        "surviving photo row DOM node must be reused in place"
    );
    assert.equal(survivingPhotoNode.classList.contains("sf-item-dragging"), true, "surviving row dragging class must remain intact");
    assert.equal(row10Thumb.getAttribute("data-sf-thumb-state"), "ready", "surviving thumbnail must not flash back to placeholder");
    assert.equal(requests.length, requestCountBeforeScroll, "surviving thumbnail must not be re-requested on scroll");
    assert.equal(
        refs.contentHost.querySelector("[data-sf-virtual-bottom]") === bottomSpacerBefore,
        true,
        "bottom spacer element must be reused and updated in place"
    );
    assert.equal(refs.contentHost.querySelector(`[data-sf-entry-path="${rows[0].entry.path}"]`) === null, true, "exited row 0 must unmount");

    // Scroll back up slightly (overlapping leading insert) without replaceChildren.
    refs.body.scrollTop = LIST_HEADER_HEIGHT_PX + 6 * LIST_ROW_HEIGHT_PX;
    refs.body.dispatchEvent({ type: "scroll" });
    assert.equal(replaceChildrenCalls, 0, "scrolling up with insertBefore must insert leading rows without replaceChildren");
    assert.equal(
        refs.contentHost.querySelector(`[data-sf-entry-path="${rows[8].entry.path}"]`) === survivingFolderNode,
        true,
        "scrolling up must keep surviving folder row intact"
    );

    // Trimming memory while hidden + ResizeObserver firing must NOT trigger thumbnail loads until restoreTrimmed.
    thumbnailService.trimMemory();
    const requestCountAfterTrim = requests.length;
    refs.body.clientHeight = 520;
    for (const notifyResize of resizeCallbacks) {
        notifyResize();
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(requests.length, requestCountAfterTrim, "ResizeObserver firing while trimmed must not fetch thumbnails");

    disposePaneVirtualizer(refs.contentHost);
    thumbnailService.dispose();

    // Verify unregisterSlot forwarding when PaneThumbnailScope exposes unregisterSlot(target).
    const unregisteredTargets = [];
    const registeredTargets = [];
    const stubScope = {
        dispose() {},
        observeAll() {},
        registerSlot(spec) {
            registeredTargets.push(spec.tileElement ?? spec.imageElement);
        },
        restoreIfTrimmed() {},
        trimMemory() {},
        unregisterSlot(target) {
            unregisteredTargets.push(target);
        },
    };
    const stubRefs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(stubRefs.root);
    stubRefs.body.clientWidth = 680;
    stubRefs.body.clientHeight = 360;
    renderPane(
        documentObject,
        UI_KIT,
        stubRefs,
        createPaneModel({
            thumbnailService: /** @type {any} */ ({
                createPaneScope: () => stubScope,
                hasThumbnails: true,
            }),
            viewMode: "grid",
            visibleRows: rows,
        })
    );
    const initialRegisteredCount = registeredTargets.length;
    assert.ok(initialRegisteredCount > 0);
    stubRefs.body.scrollTop = 18 + 8 * 192;
    stubRefs.body.dispatchEvent({ type: "scroll" });
    assert.ok(unregisteredTargets.length > 0, "exited virtualized tiles must invoke thumbnailScope.unregisterSlot");
    disposePaneVirtualizer(stubRefs.contentHost);
});

test("inspector blocks 0-byte and .nom stage thumbnails even when preview.thumbnailSupported is true and updates openWithApps in place without thumbnail flicker", async () => {
    const documentObject = new MockDocument();
    const container = documentObject.createElement("div");
    documentObject.body.appendChild(container);

    const requestedTargets = [];
    const lifecycle = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: {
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
                        url: `blob:insp-${requestedTargets.length}`,
                        width: 256,
                    };
                },
            },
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

test("cohesive view split modules expose expected exports and keep chrome re-exports identical", async () => {
    const [paneItems, inspectorPreview, settingsView] = await Promise.all([
        import("../ui/file_browser_pane_items.js"),
        import("../ui/file_browser_inspector_preview.js"),
        import("../ui/file_browser_settings_view.js"),
    ]);
    assert.equal(typeof paneItems.buildGridTile, "function");
    assert.equal(typeof paneItems.buildListColumnHeader, "function");
    assert.equal(typeof paneItems.buildListRow, "function");
    assert.equal(typeof inspectorPreview.buildPreviewSectionSignature, "function");
    assert.equal(typeof inspectorPreview.resolveStageThumbnailBindingSpec, "function");
    assert.equal(typeof inspectorPreview.syncInspectorStageThumbnail, "function");
    assert.equal(typeof inspectorPreview.syncTierBPreviewSection, "function");
    assert.equal(settingsView.buildSettingsDom === buildSettingsDom, true, "chrome view must explicitly re-export buildSettingsDom");
    assert.equal(settingsView.renderSettingsState === renderSettingsState, true, "chrome view must explicitly re-export renderSettingsState");
});
