// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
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
import { renderDetailsInspector } from "../ui/file_browser_inspector_view.js";
import {
    buildPaneDom,
    getPaneScrollContainer,
    renderPane,
    scrollPaneCursorIntoView,
    syncPaneSelectionDom,
} from "../ui/file_browser_pane_view.js";
import {
    EMPTY_STRING_SET,
    getExplorerStyleScope,
    getFirstElementChild,
    isPointInPositiveRect,
    resolveEventElement,
} from "../ui/file_browser_ui_helpers.js";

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

    // Changing openWithApps list must rebuild DOM with the new options.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: [...apps, { id: "gedit", isDefault: false, name: "Text Editor" }],
        selectedAppId: "gedit",
        selectedEntries: [fileEntry],
    });
    const rebuiltSelect = container.querySelector("[data-sf-opens-with]");
    assert.ok(rebuiltSelect && rebuiltSelect !== originalSelect, "changed openWithApps must rebuild <select>");
    assert.equal(rebuiltSelect.value, "gedit");
    assert.equal(rebuiltSelect.children.length, 3);

    // Changing entry metadata (sizeBytes) must rebuild DOM.
    renderDetailsInspector(documentObject, UI_KIT, container, {
        capabilities,
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [{ ...fileEntry, sizeBytes: 4096 }],
    });
    const metadataRebuiltSelect = container.querySelector("[data-sf-opens-with]");
    assert.ok(metadataRebuiltSelect && metadataRebuiltSelect !== rebuiltSelect);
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
    assert.equal(nextViewModeInCycle("grid"), "columns");
    assert.equal(nextViewModeInCycle("columns"), "list");

    for (const unsafeMode of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty", "", null, undefined]) {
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
    assert.equal(footerRefs.viewModeButton.title, "Show as columns");
    const gridIconNode = footerRefs.viewModeButton.children[0];
    assert.ok(gridIconNode);

    // Same-mode re-render must preserve the existing SVG icon node.
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "grid");
    assert.ok(
        footerRefs.viewModeButton.children[0] === gridIconNode,
        "unchanged footer view mode must preserve SVG DOM node"
    );

    // Switching mode updates icon and label.
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "columns");
    assert.equal(footerRefs.viewModeButton.title, "Show as list");
    assert.ok(footerRefs.viewModeButton.children[0] !== gridIconNode);

    // Clearing children or replacing with a foreign node externally forces rebuild on same mode.
    footerRefs.viewModeButton.replaceChildren(documentObject.createElement("span"));
    renderLeftFooterState(documentObject, UI_KIT, footerRefs, "columns");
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

    // Vault trailing slash normalization.
    renderLeftSidebar(documentObject, UI_KIT, sidebarRefs, {
        activeLocation: { kind: "directory", path: "notes/", title: "notes" },
        capabilities: createCapabilities({ mode: "vault" }),
        places: [{ icon: "folder", id: "notes", kind: "pinned", label: "notes", path: "notes" }],
    });
    assert.equal(
        sidebarRefs.placesList.querySelector('[data-sf-place-path="notes"]')?.classList.contains("sf-sidebar-item-active"),
        true,
        "vault path with trailing slash must match place"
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
            viewMode: "columns",
        },
    });
    assert.equal(settingsRefs.root.classList.contains("skit-card"), true);
    assert.equal(settingsRefs.sortSelect.classList.contains("skit-select"), true);
    assert.equal(settingsRefs.viewModeSelect.classList.contains("skit-select"), true);
    assert.equal(settingsRefs.resetHiddenButton.classList.contains("skit-btn"), true);
    assert.equal(settingsRefs.foldersFirstToggle.button.getAttribute("role"), "switch");
    assert.equal(settingsRefs.hiddenToggle.button.getAttribute("role"), "switch");
    assert.equal(settingsRefs.startSplitToggle.button.getAttribute("role"), "switch");
    assert.equal(settingsRefs.sortSelect.value, "size");
    assert.equal(settingsRefs.viewModeSelect.value, "columns");
    assert.equal(settingsRefs.foldersFirstToggle.isChecked(), false);
    assert.equal(settingsRefs.foldersFirstToggle.button.getAttribute("aria-checked"), "false");
    assert.equal(settingsRefs.hiddenToggle.isChecked(), true);
    assert.equal(settingsRefs.hiddenToggle.button.getAttribute("aria-checked"), "true");
    assert.equal(settingsRefs.startSplitToggle.isChecked(), true);
    assert.equal(settingsRefs.startSplitToggle.button.getAttribute("aria-checked"), "true");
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

test("renderColumnsView preserves scrollTop on same location and resets to 0 on navigation", () => {
    const documentObject = new MockDocument();
    const refs = buildPaneDom(documentObject, UI_KIT, "left");
    documentObject.body.appendChild(refs.root);

    const fileEntry = createEntry({ name: "notes.txt", path: "/home/stefan/notes.txt", sizeBytes: 512 });
    const baseModel = createPaneModel({
        selectedEntries: [fileEntry],
        selectedIds: new Set([fileEntry.path]),
        viewMode: "columns",
        visibleRows: [{ depth: 0, entry: fileEntry, expanded: false }],
    });

    renderPane(documentObject, UI_KIT, refs, baseModel);
    const listColBefore = refs.contentHost.querySelector(".sf-columns-list");
    const detailColBefore = refs.contentHost.querySelector(".sf-columns-detail");
    assert.ok(listColBefore && detailColBefore);
    listColBefore.scrollTop = 145;
    detailColBefore.scrollTop = 72;

    // Re-render same location -> scroll positions preserved!
    renderPane(documentObject, UI_KIT, refs, baseModel);
    const listColSame = refs.contentHost.querySelector(".sf-columns-list");
    const detailColSame = refs.contentHost.querySelector(".sf-columns-detail");
    assert.ok(listColSame && detailColSame);
    assert.equal(listColSame.scrollTop, 145, "same-location columns re-render must preserve list scrollTop");
    assert.equal(detailColSame.scrollTop, 72, "same-location columns re-render must preserve detail scrollTop");

    // Navigate to a different location -> scroll positions reset to 0!
    refs.body.scrollTop = 88;
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            location: { kind: "directory", path: "/home/stefan/Documents", title: "Documents" },
            viewMode: "columns",
            visibleRows: [],
        })
    );
    const listColNav = refs.contentHost.querySelector(".sf-columns-list");
    const detailColNav = refs.contentHost.querySelector(".sf-columns-detail");
    assert.equal(refs.body.scrollTop, 0);
    assert.equal(listColNav?.scrollTop, 0, "navigating to another folder must reset columns list scrollTop");
    assert.equal(detailColNav?.scrollTop, 0, "navigating to another folder must reset columns detail scrollTop");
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
    syncPaneSelectionDom(documentObject, UI_KIT, refs, {
        capabilities: createCapabilities(),
        cursorId: entries[4].path,
        cutPaths: new Set([entries[3].path]),
        openWithApps: [],
        selectedAppId: null,
        selectedEntries: [entries[3], entries[4]],
        selectedIds: new Set([entries[3].path, entries[4].path]),
        viewMode: "list",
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

    // Columns mode syncPaneSelectionDom updates embedded inspector without scanning and preserves <select>.
    const apps = [
        { id: "nvim", isDefault: true, name: "Neovim" },
        { id: "code", isDefault: false, name: "VS Code" },
    ];
    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({
            cursorId: entries[0].path,
            openWithApps: apps,
            selectedAppId: "nvim",
            selectedEntries: [entries[0]],
            selectedIds: new Set([entries[0].path]),
            viewMode: "columns",
            visibleRows,
        })
    );
    const colSelect = refs.contentHost.querySelector("[data-sf-opens-with]");
    assert.ok(colSelect);
    queryAllCalls = 0;
    syncPaneSelectionDom(documentObject, UI_KIT, refs, {
        capabilities: createCapabilities(),
        cursorId: entries[0].path,
        cutPaths: new Set(),
        openWithApps: apps,
        selectedAppId: "code",
        selectedEntries: [entries[0]],
        selectedIds: new Set([entries[0].path]),
        viewMode: "columns",
    });
    assert.equal(queryAllCalls, 0, "columns syncPaneSelectionDom must use cached detail column without querySelectorAll");
    assert.ok(refs.contentHost.querySelector("[data-sf-opens-with]") === colSelect);
    assert.equal(colSelect.value, "code");

    // Fallback path when contentHost is populated externally (bypassing renderPane).
    const externalRow = documentObject.createElement("div");
    externalRow.setAttribute("data-sf-entry-path", "/external/a.txt");
    const externalDetail = documentObject.createElement("div");
    externalDetail.setAttribute("data-sf-columns-inspector", "left");
    let externalScrolled = false;
    externalRow.scrollIntoView = () => {
        externalScrolled = true;
    };
    refs.contentHost.replaceChildren(externalRow, externalDetail);
    queryAllCalls = 0;
    syncPaneSelectionDom(documentObject, UI_KIT, refs, {
        capabilities: createCapabilities(),
        cursorId: "/external/a.txt",
        cutPaths: new Set(["/external/a.txt"]),
        openWithApps: [],
        selectedAppId: null,
        selectedEntries: [entries[0]],
        selectedIds: new Set(["/external/a.txt"]),
        viewMode: "columns",
    });
    assert.equal(queryAllCalls, 2, "unindexed columns contentHost must fall back to querySelectorAll + inspector query");
    assert.equal(externalRow.classList.contains("sf-item-selected"), true);
    assert.equal(externalRow.classList.contains("sf-item-cursor"), true);
    assert.equal(externalRow.classList.contains("sf-item-cut"), true);
    assert.equal(externalRow.getAttribute("aria-selected"), "true");
    assert.ok(externalDetail.textContent.includes(entries[0].name));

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

    for (const viewMode of /** @type {Array<"columns" | "grid" | "list">} */ (["list", "grid", "columns"])) {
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

    // Indexed getPaneScrollContainer avoids querySelector across list, grid, and columns modes.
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
    assert.equal(getPaneScrollContainer(refs), refs.body, "indexed list mode resolves refs.body in O(1)");
    assert.equal(queryCalls, 0, "indexed list mode must not call querySelector");

    renderPane(
        documentObject,
        UI_KIT,
        refs,
        createPaneModel({ viewMode: "columns", visibleRows: [{ depth: 0, entry, expanded: false }] })
    );
    const indexedColumnsList = getPaneScrollContainer(refs);
    assert.equal(indexedColumnsList.className, "sf-columns-list", "indexed columns mode resolves list node in O(1)");
    assert.equal(queryCalls, 0, "indexed columns mode must not call querySelector");

    // Replacing contentHost externally invalidates the WeakMap index and triggers querySelector fallback.
    const externalList = documentObject.createElement("div");
    externalList.className = "sf-columns-list";
    refs.contentHost.replaceChildren(externalList);
    assert.equal(getPaneScrollContainer(refs), externalList, "unindexed contentHost must fall back to querySelector");
    assert.equal(queryCalls, 1);
});
