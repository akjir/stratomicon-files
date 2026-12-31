// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createExplorerLocation, getExplorerViewState } from "../ui/domain/file_browser_model.js";
import { createInitialExplorerState, indexVisibleRows } from "../ui/domain/file_browser_state.js";
import { EMPTY_STRING_SET } from "../ui/domain/file_browser_ui_helpers.js";
import {
    LIST_HEADER_HEIGHT_PX,
    LIST_ROW_HEIGHT_PX,
    VIRTUALIZE_THRESHOLD,
} from "../ui/domain/file_browser_virtualizer.js";
import { createExplorerThumbnailService } from "../ui/ops/file_browser_thumbnails.js";
import { buildExplorerActions } from "../ui/shell/file_browser_actions.js";
import {
    bindPaneInteractions,
    clearPinnedReorderIndicator,
    resolveExplorerDropTarget,
} from "../ui/shell/file_browser_interactions.js";
import {
    buildMenuActionHandlers,
    openEmptyContextMenuAction,
    openEntryContextMenuAction,
    openPlaceContextMenuAction,
} from "../ui/shell/file_browser_menu_actions.js";
import { createExplorerShortcutManager } from "../ui/shell/file_browser_shortcuts.js";
import { buildLeftPanelDom, renderLeftSidebar } from "../ui/views/file_browser_chrome_view.js";
import { disposePaneVirtualizer, getPaneEntryElement } from "../ui/views/file_browser_pane_content.js";
import { buildPaneDom, renderPane } from "../ui/views/file_browser_pane_view.js";
import { createMockThumbnailsApi, MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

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
        openContextMenu(spec) {
            shownMenus.push(spec.items);
        },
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
        shell: { isModalOpen: () => false, openContextMenu() {} },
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

    // 3. Concurrent sort persistence updates rows immediately before persistence and drops stale epoch before second persistOption.
    const firstSort = actions.setSortBy("size");
    assert.equal(rebuildCount, 1, "setSortBy must rebuild rows immediately before awaiting persistence");
    const secondSort = actions.setSortBy("name");
    assert.equal(rebuildCount, 2, "second setSortBy must rebuild rows immediately");
    assert.equal(persisted.length, 2);
    // Resolve secondSort's sort_by, then its sort_direction, then stale firstSort's sort_by.
    persistResolvers[1]();
    await Promise.resolve();
    assert.equal(persisted.length, 3);
    assert.equal(persisted[2].key, "sort_direction");
    assert.equal(persisted[2].value, "asc");
    persistResolvers[2]();
    await secondSort;
    assert.equal(rebuildCount, 2, "resolving current sort persistence without drift must not trigger redundant rebuild");
    persistResolvers[0]();
    await firstSort;
    assert.equal(persisted.length, 3, "stale sort persistence must bail before writing stale sort_direction");
    assert.equal(rebuildCount, 2, "stale sort persistence must not trigger extra rebuildAllRows");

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
    assert.equal(paneRefs.root.querySelector(".sf-tabbar") === null, true, "pane DOM must not render a tab bar");
    assert.equal(
        paneRefs.root.querySelector("[data-sf-toggle-split]") === null,
        true,
        "pane DOM must not render a split button"
    );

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
            thumbnails: createMockThumbnailsApi({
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
                        url: `blob:null/virt-${requests.length}`,
                        width: 64,
                    };
                },
            }),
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

test("menu entry guards bail before selection/epoch/preventDefault, Recents disables Compress, and subtree/places/marquee fast paths avoid redundant work", async () => {
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(UI_KIT);
    state.capabilities = createCapabilities({ canCompress: true, mode: "system" });
    const fileEntry = createEntry({ name: "report.txt", path: "/home/stefan/report.txt" });
    const folderEntry = createEntry({ isDir: true, name: "docs", path: "/home/stefan/docs" });
    indexVisibleRows(state.pane, [
        { depth: 0, entry: folderEntry, expanded: false },
        { depth: 0, entry: fileEntry, expanded: false },
    ]);
    state.places = [{ icon: "folder", id: "p-docs", kind: "user_dir", label: "Docs", path: "/home/stefan/docs" }];

    // 1. Entry & Place context menus check isPopoverOpen / editingAddress BEFORE selection mutation, epoch bump, or preventDefault().
    let popoverOpen = true;
    const shownMenus = [];
    const menuActions = buildMenuActionHandlers({
        adapter: /** @type {any} */ ({}),
        fileOps: /** @type {any} */ ({}),
        handleHidePlace: async () => {},
        handleOpenNewWindow: async () => null,
        handleTogglePin: async () => {},
        lifecycleSignal: new AbortController().signal,
        navigatePane: async () => {},
        notifyStatus() {},
        persistOption: async () => {},
        refreshAllPanes: async () => {},
        refreshPane: async () => "ok",
        refreshPlaces: async () => {},
        setShowHidden: async () => {},
        state,
        syncSelectionView() {},
    });
    const menuDeps = /** @type {any} */ ({
        getSelected: () => (state.pane.selection.selectedIds.has(fileEntry.path) ? [fileEntry] : []),
        isActiveOwner: () => true,
        lifecycleSignal: new AbortController().signal,
        overlays: { isModalOpen: () => false, isPopoverOpen: () => popoverOpen },
        refreshInspectorApps: async () => false,
        shell: { isModalOpen: () => false, openContextMenu: (spec) => shownMenus.push(spec.items) },
        state,
        syncSelectionView() {},
    });

    const epochBefore = state.entryMenuEpoch;
    let prevented = false;
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, /** @type {any} */ ({
        clientX: 20,
        clientY: 20,
        preventDefault() {
            prevented = true;
        },
    }));
    assert.equal(prevented, false, "popover open must bail BEFORE preventDefault()");
    assert.equal(state.entryMenuEpoch, epochBefore, "popover open must bail BEFORE bumping entryMenuEpoch");
    assert.equal(state.pane.selection.selectedIds.size, 0, "popover open must bail BEFORE mutating selection");

    openPlaceContextMenuAction(menuDeps, menuActions, "/home/stefan/docs", /** @type {any} */ ({
        clientX: 10,
        clientY: 10,
        preventDefault() {
            prevented = true;
        },
    }));
    assert.equal(prevented, false, "place menu must bail BEFORE preventDefault() when popover is open");
    assert.equal(state.entryMenuEpoch, epochBefore);

    popoverOpen = false;
    state.pane.editingAddress = true;
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, /** @type {any} */ ({
        clientX: 20,
        clientY: 20,
        preventDefault() {
            prevented = true;
        },
    }));
    openPlaceContextMenuAction(menuDeps, menuActions, "/home/stefan/docs", /** @type {any} */ ({
        clientX: 10,
        clientY: 10,
        preventDefault() {
            prevented = true;
        },
    }));
    assert.equal(prevented, false, "editingAddress must bail BEFORE preventDefault()");
    assert.equal(state.entryMenuEpoch, epochBefore);
    assert.equal(state.pane.selection.selectedIds.size, 0);
    state.pane.editingAddress = false;

    // 2. Recents view passes canCompressInLocation: false so Compress menu item is disabled.
    state.navigation.location = createExplorerLocation({ kind: "recents", title: "Recents" }, "~");
    state.pane.openWithAppsPath = fileEntry.path;
    openEntryContextMenuAction(menuDeps, menuActions, fileEntry.path, /** @type {any} */ ({
        clientX: 20,
        clientY: 20,
        preventDefault() {},
    }));
    assert.equal(shownMenus.length, 1);
    const compressInRecents = shownMenus[0].find((item) => item.label === "Compress");
    assert.equal(compressInRecents?.disabled, true, "Compress must be disabled in Recents view");

    // 3. toggleExpandFolder delegates to collapseSubtree (0 RPCs) and expandSubtree (1 RPC), and resetHiddenPlaces calls reprojectPlaces.
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "/home/stefan" }, "~");
    const expandedCalls = [];
    const collapsedCalls = [];
    let fullRefreshCalls = 0;
    let reprojectCalls = 0;
    let refreshPlacesCalls = 0;
    const batchWrites = [];
    const { actions } = buildExplorerActions(/** @type {any} */ ({
        adapter: { listDirectory: async () => ({ entries: [] }) },
        cancelPaneSearchJob() {},
        collapseSubtree(dirPath) {
            collapsedCalls.push(dirPath);
            getExplorerViewState(state.navigation).expandedDirs.delete(dirPath);
            return true;
        },
        documentObject,
        expandSubtree: async (dirPath) => {
            expandedCalls.push(dirPath);
            getExplorerViewState(state.navigation).expandedDirs.add(dirPath);
            return "ok";
        },
        fileOps: {},
        getSelected: () => [],
        handleHidePlace: async () => {},
        handleOpenNewWindow: async () => null,
        handlePinFolders: async () => {},
        handleReorderPinnedPath: async () => {},
        handleSetRestoreSession: async () => {},
        handleTogglePin: async () => {},
        isActiveOwner: () => true,
        lifecycleSignal: new AbortController().signal,
        navigateHistory: async () => {},
        navigatePane: async () => {},
        notifyStatus() {},
        overlays: { closePopover() {}, isModalOpen: () => false, isPopoverOpen: () => false, showPopover() {}, showShortcutsModal() {} },
        persistOption: async () => {},
        persistOptionsBatch: async (entries) => {
            batchWrites.push(entries);
        },
        rebuildAllRows() {},
        refreshAllPanes: async () => {},
        refreshInspectorApps: async () => false,
        refreshPane: async () => {
            fullRefreshCalls += 1;
            return "ok";
        },
        refreshPlaces: async () => {
            refreshPlacesCalls += 1;
        },
        renderPaneOnly() {},
        reprojectPlaces() {
            reprojectCalls += 1;
            return true;
        },
        resolveViewMode: () => "list",
        schedulePaneSearch() {},
        shell: { isModalOpen: () => false },
        state,
        syncAllViews() {},
        syncSelectionView() {},
    }));

    actions.toggleExpandFolder("/home/stefan/docs");
    assert.deepEqual(expandedCalls, ["/home/stefan/docs"]);
    assert.equal(fullRefreshCalls, 0, "expand must delegate to expandSubtree instead of full refreshPane");
    actions.toggleExpandFolder("/home/stefan/docs");
    assert.deepEqual(collapsedCalls, ["/home/stefan/docs"]);
    assert.equal(fullRefreshCalls, 0, "collapse must delegate to collapseSubtree instead of full refreshPane");

    await actions.resetHiddenPlaces();
    assert.equal(reprojectCalls, 1, "resetHiddenPlaces must use reprojectPlaces when available");
    assert.equal(refreshPlacesCalls, 0, "resetHiddenPlaces must skip redundant listPlaces RPC when reprojectPlaces succeeds");

    await actions.setSortBy("size");
    assert.deepEqual(batchWrites, [[["sort_by", "size"], ["sort_direction", "desc"]]], "setSortBy must use atomic persistOptionsBatch");

    // 4. Marquee drag coalesces pointermove via requestAnimationFrame, skips unchanged selection updates, avoids full inspector churn mid-drag, and calls renderChromeOnly once on release.
    const paneRefs = buildPaneDom(documentObject, UI_KIT);
    documentObject.body.appendChild(paneRefs.root);
    paneRefs.body.setBoundingRect({ bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 });
    const listRoot = documentObject.createElement("div");
    listRoot.className = "sf-list-view";
    listRoot.setBoundingRect({ bottom: 300, height: 300, left: 0, right: 400, top: 0, width: 400 });
    const rowNode = documentObject.createElement("div");
    rowNode.setAttribute("data-sf-entry-path", fileEntry.path);
    rowNode.setBoundingRect({ bottom: 100, height: 30, left: 10, right: 190, top: 70, width: 180 });
    listRoot.appendChild(rowNode);
    paneRefs.contentHost.replaceChildren(listRoot);

    const rafQueue = [];
    const cancelledFrames = [];
    let nextRafId = 1;
    const rafGlobal = {
        cancelAnimationFrame(id) {
            cancelledFrames.push(id);
        },
        requestAnimationFrame(cb) {
            const id = nextRafId++;
            rafQueue.push({ cb, id });
            return id;
        },
    };
    let fastSelectionSyncs = 0;
    let fullSelectionSyncs = 0;
    let chromeOnlyCalls = 0;
    const marqueeAbort = new AbortController();
    bindPaneInteractions({
        controller: /** @type {any} */ ({
            actions,
            isInteractionBlocked: () => false,
            refreshInspectorApps: async () => false,
            refreshInspectorPreview: async () => false,
            renderChromeOnly() {
                chromeOnlyCalls += 1;
            },
            syncPaneSelectionOnly() {
                fastSelectionSyncs += 1;
            },
            syncSelectionView() {
                fullSelectionSyncs += 1;
            },
        }),
        documentObject,
        dragController: /** @type {any} */ ({ beginDrag() {}, shouldSuppressClick: () => false }),
        globalObject: rafGlobal,
        refs: paneRefs,
        signal: marqueeAbort.signal,
        state,
    });
    UI_KIT.selection.clearSelection(state.pane.selection);

    paneRefs.contentHost.dispatchEvent({ button: 0, clientX: 5, clientY: 10, pointerId: 21, target: listRoot, type: "pointerdown" });
    documentObject.dispatchEvent({ clientX: 40, clientY: 75, pointerId: 21, type: "pointermove" });
    documentObject.dispatchEvent({ clientX: 60, clientY: 85, pointerId: 21, type: "pointermove" });
    documentObject.dispatchEvent({ clientX: 80, clientY: 95, pointerId: 21, type: "pointermove" });
    assert.equal(rafQueue.length, 1, "multiple pointermove events in one frame must coalesce into a single rAF");
    assert.equal(fastSelectionSyncs, 0, "selection updates must wait for rAF flush");

    // Flush frame 1 -> selects fileEntry once via fast pane-only path (zero full inspector churn).
    rafQueue.shift().cb(16);
    assert.equal(fastSelectionSyncs, 1, "rAF flush must update pane selection via fast path");
    assert.equal(fullSelectionSyncs, 0, "mid-drag marquee must not trigger full inspector render");
    assert.equal(chromeOnlyCalls, 0, "mid-drag marquee must not trigger renderChromeOnly");

    // Move again inside same selection bounds -> unchanged selection must skip syncPaneSelectionOnly!
    documentObject.dispatchEvent({ clientX: 85, clientY: 96, pointerId: 21, type: "pointermove" });
    assert.equal(rafQueue.length, 1);
    rafQueue.shift().cb(32);
    assert.equal(fastSelectionSyncs, 1, "unchanged marquee selection must skip redundant DOM selection sync");

    // Release pointer -> runs renderChromeOnly ONCE to update inspector cleanly.
    documentObject.dispatchEvent({ clientX: 85, clientY: 96, pointerId: 21, type: "pointerup" });
    assert.equal(chromeOnlyCalls, 1, "marquee cleanup must run renderChromeOnly once on release");
    marqueeAbort.abort();
});
