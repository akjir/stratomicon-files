// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { probeExplorerCapabilities } from "../ui/adapters/fs_adapter_capabilities.js";
import {
    buildPluginEventTopic,
    createDefaultVaultCapabilities,
    emitPluginEvent,
    PLUGIN_EVENT_TOPICS,
    PLUGIN_ID,
} from "../ui/domain/file_browser_constants.js";
import { createExplorerLocation } from "../ui/domain/file_browser_model.js";
import {
    bumpEntryMenuEpoch,
    createInitialExplorerState,
    markDirtyWhileInactive,
    setActiveVaultIdentity,
    setPendingFocusPath,
} from "../ui/domain/file_browser_state.js";
import { createPaneVirtualizer, VIRTUALIZE_THRESHOLD } from "../ui/domain/file_browser_virtualizer.js";
import { createFileOperations } from "../ui/ops/file_browser_ops.js";
import { createExplorerThumbnailService } from "../ui/ops/file_browser_thumbnails.js";
import { buildMenuActionHandlers } from "../ui/shell/file_browser_menu_actions.js";
import { activate } from "../ui/stratomicon-files.js";
import {
    disposePaneVirtualizer,
    renderGridView,
    renderListView,
} from "../ui/views/file_browser_pane_content.js";
import {
    createMockPluginContext,
    createMockThumbnailsApi,
    MockDocument,
} from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATIC_IMPORT_RE = /^\s*(?:import|export)\s+[\s\S]*?\s+from\s+["'](\.[^"']+)["']/gm;

function stripJsComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function collectStaticImportClosure(startRelPath) {
    const visited = new Set([startRelPath]);
    const queue = [startRelPath];
    while (queue.length > 0) {
        const current = queue.shift();
        const fullPath = path.join(REPOSITORY_ROOT, current);
        const clean = stripJsComments(fs.readFileSync(fullPath, "utf8"));
        let match = STATIC_IMPORT_RE.exec(clean);
        while (match !== null) {
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(current), match[1]));
            if (!visited.has(target)) {
                visited.add(target);
                queue.push(target);
            }
            match = STATIC_IMPORT_RE.exec(clean);
        }
        STATIC_IMPORT_RE.lastIndex = 0;
    }
    return visited;
}

function createVirtualRows(count, prefix = "item") {
    const rows = [];
    for (let index = 0; index < count; index += 1) {
        const name = `${prefix}-${String(index).padStart(4, "0")}.png`;
        rows.push({
            depth: 0,
            entry: {
                childCount: null,
                createdAtMs: 1700000000000,
                documentId: null,
                extension: "png",
                isDir: false,
                isExecutable: false,
                isHidden: false,
                isNom: false,
                isReadonly: false,
                isSymlink: false,
                mimeType: "image/png",
                modifiedAtMs: 1700000000000 + index * 1000,
                name,
                originalPath: null,
                path: `/home/stefan/photos/${name}`,
                permissionsText: "rw-r--r--",
                sizeBytes: 1024 + index,
                symlinkTarget: null,
                trashId: null,
            },
            expanded: false,
        });
    }
    return rows;
}

test("dynamic import splitting isolates entrypoint, Settings iframe, and deferred browser modules", () => {
    const entryClosure = collectStaticImportClosure("ui/stratomicon-files.js");
    assert.equal(entryClosure.size <= 2, true, `expected <= 2 static entry files, got ${entryClosure.size}`);
    assert.equal(entryClosure.has("ui/shell/file_browser_window_runtime.js"), false);
    assert.equal(entryClosure.has("ui/shell/file_browser_settings_surface.js"), false);

    const settingsClosure = collectStaticImportClosure("ui/shell/file_browser_settings_surface.js");
    assert.equal(settingsClosure.size <= 10, true, `expected <= 10 static Settings files, got ${settingsClosure.size}`);
    assert.equal(settingsClosure.has("ui/shell/file_browser_controller.js"), false);
    assert.equal(settingsClosure.has("ui/ops/file_browser_ops.js"), false);
    assert.equal(settingsClosure.has("ui/adapters/fs_adapter.js"), false);
    assert.equal(settingsClosure.has("ui/views/file_browser_pane_view.js"), false);
    assert.equal(settingsClosure.has("ui/views/file_browser_context_menu.js"), false);

    const browserClosure = collectStaticImportClosure("ui/shell/file_browser_window_runtime.js");
    assert.equal(browserClosure.has("ui/shell/file_browser_settings_surface.js"), false);
    assert.equal(browserClosure.has("ui/views/file_browser_settings_view.js"), false);
    assert.equal(browserClosure.has("ui/views/file_browser_context_menu.js"), false);
    assert.equal(browserClosure.has("ui/views/file_browser_compress_dialog.js"), false);
    assert.equal(browserClosure.has("ui/ops/file_browser_batch_rename.js"), false);
    assert.equal(browserClosure.has("ui/ops/file_browser_batch_rename_plan.js"), false);
    assert.equal(browserClosure.has("ui/views/file_browser_batch_rename_modal.js"), false);

    // STRAT-PLUGIN 0.5.0 per-slot entrypoints isolate settings and window iframes statically.
    const settingsEntryClosure = collectStaticImportClosure("ui/entries/files_settings_entry.js");
    assert.equal(
        settingsEntryClosure.size <= 11,
        true,
        `expected <= 11 static files_settings_entry files, got ${settingsEntryClosure.size}`
    );
    assert.equal(settingsEntryClosure.has("ui/shell/file_browser_window_runtime.js"), false);
    assert.equal(settingsEntryClosure.has("ui/shell/file_browser_controller.js"), false);

    const windowEntryClosure = collectStaticImportClosure("ui/entries/files_window_entry.js");
    assert.equal(windowEntryClosure.has("ui/shell/file_browser_window_runtime.js"), true);
    assert.equal(windowEntryClosure.has("ui/shell/file_browser_settings_surface.js"), false);
    assert.equal(windowEntryClosure.has("ui/views/file_browser_settings_view.js"), false);
    assert.equal(windowEntryClosure.has("ui/views/file_browser_context_menu.js"), false);
});

test("activate awaits synchronous IframeSandbox-style slot mounts and cleans up cleanly on dispose", async () => {
    const harness = createMockPluginContext();
    const origRegisterSettings = harness.context.shell.registerSettingsSection;
    let settingsMountedContainer = null;
    harness.context.shell.registerSettingsSection = (spec) => {
        const disposeReg = origRegisterSettings(spec);
        settingsMountedContainer = harness.settingsHost;
        const cleanupMount = spec.mount(settingsMountedContainer);
        return () => {
            cleanupMount();
            disposeReg();
        };
    };

    const handle = await activate(harness.context);
    assert.equal(
        harness.settingsHost.querySelector(".sf-settings-heading")?.textContent,
        "Files options",
        "activate must await dynamic Settings surface mount before resolving"
    );
    handle.dispose();
    assert.equal(harness.settingsHost.children.length, 0, "dispose must unmount dynamic Settings card");
});

test("renderListView reuses virtualizer, root DOM, and IntersectionObserver across same-mode refreshes and disposes on view switch", () => {
    const documentObject = new MockDocument();
    const scrollContainer = documentObject.createElement("div");
    const host = documentObject.createElement("div");
    scrollContainer.clientWidth = 960;
    scrollContainer.clientHeight = 360;
    scrollContainer.appendChild(host);
    documentObject.body.appendChild(scrollContainer);

    let observerConstructions = 0;
    let observerDisconnects = 0;
    class CountingIntersectionObserver {
        constructor(callback) {
            observerConstructions += 1;
            this.callback = callback;
            this.observed = new Set();
        }
        disconnect() {
            observerDisconnects += 1;
            this.observed.clear();
        }
        observe(target) {
            this.observed.add(target);
        }
        unobserve(target) {
            this.observed.delete(target);
        }
    }

    const abortController = new AbortController();
    const globalObject = { IntersectionObserver: CountingIntersectionObserver };
    const thumbnailService = createExplorerThumbnailService({
        context: {
            globalObject,
            thumbnails: createMockThumbnailsApi({
                async request() {
                    return { animated: false, mimeType: "image/png", release() {}, status: "ready", url: "blob:null/test" };
                },
            }),
        },
        globalObject,
        lifecycleSignal: abortController.signal,
    });

    const baseCaps = {
        ...createDefaultVaultCapabilities(),
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
    };
    const baseModel = {
        canGoBack: false,
        canGoForward: false,
        canGoUp: true,
        capabilities: baseCaps,
        cursorId: null,
        cutPaths: new Set(),
        editingAddress: false,
        globalObject,
        location: createExplorerLocation({ kind: "directory", path: "/home/stefan/photos" }, "~"),
        searchOpen: false,
        searchQuery: "",
        selectedIds: new Set(),
        sortBy: "name",
        sortDirection: "asc",
        thumbnailService,
        truncated: false,
        viewMode: "list",
        visibleRows: createVirtualRows(260, "alpha"),
    };

    renderListView(documentObject, STRATOMICON_UI, host, baseModel, 1700000000000, scrollContainer);
    const firstListRoot = host.children[0] ?? null;
    assert.equal(Boolean(firstListRoot), true);
    assert.equal(observerConstructions, 1, "initial virtualized List render creates one IntersectionObserver");
    assert.equal(
        host.querySelector('[data-sf-sort-column="name"]')?.getAttribute("aria-sort"),
        "ascending"
    );

    // Same-mode refresh with new sort direction and rows reuses root node and IntersectionObserver.
    renderListView(
        documentObject,
        STRATOMICON_UI,
        host,
        {
            ...baseModel,
            sortBy: "size",
            sortDirection: "desc",
            visibleRows: createVirtualRows(240, "beta"),
        },
        1700000005000,
        scrollContainer
    );
    assert.equal(host.children[0] === firstListRoot, true, "same-mode virtualized refresh must reuse list root DOM");
    assert.equal(observerConstructions, 1, "same-mode refresh must reuse existing IntersectionObserver");
    assert.equal(observerDisconnects, 0, "same-mode refresh must not disconnect active IntersectionObserver");
    assert.equal(
        host.querySelector('[data-sf-sort-column="size"]')?.getAttribute("aria-sort"),
        "descending",
        "sticky list header must update sort indicator in place"
    );
    const refreshedBetaRow = host.querySelector('[data-sf-entry-path="/home/stefan/photos/beta-0000.png"]');
    assert.equal(
        refreshedBetaRow !== null,
        true,
        "reused virtualizer must render refreshed row dataset"
    );

    // Switching to Grid mode disposes the List virtualizer/observer and mounts a fresh Grid view.
    renderGridView(
        documentObject,
        STRATOMICON_UI,
        host,
        { ...baseModel, viewMode: "grid", visibleRows: createVirtualRows(240, "beta") },
        1700000006000,
        scrollContainer
    );
    assert.equal(host.children[0] === firstListRoot, false, "switching view mode must mount fresh view root");
    assert.equal(observerDisconnects, 1, "switching view mode must disconnect previous IntersectionObserver");
    assert.equal(observerConstructions, 2, "grid view mounts its own IntersectionObserver");

    disposePaneVirtualizer(host);
    assert.equal(observerDisconnects, 2, "disposePaneVirtualizer disconnects active observer");
    thumbnailService.dispose();
    abortController.abort();
});

test("centralized event helper, lightweight capability probe, and state mutators behave deterministically", async () => {
    const emitted = [];
    const rejectingShell = {
        emit(topic, payload) {
            emitted.push({ payload, topic });
            return Promise.reject(new Error("bridge closed"));
        },
    };
    assert.deepEqual(Object.keys(PLUGIN_EVENT_TOPICS), ["FS_MUTATED"]);
    assert.equal(buildPluginEventTopic("", PLUGIN_EVENT_TOPICS.FS_MUTATED), `${PLUGIN_ID}:fs-mutated`);
    assert.doesNotThrow(() =>
        emitPluginEvent(rejectingShell, PLUGIN_ID, PLUGIN_EVENT_TOPICS.FS_MUTATED, { sourceWindowId: "win-1" })
    );
    await Promise.resolve();
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].topic, `${PLUGIN_ID}:fs-mutated`);

    const vaultCaps = await probeExplorerCapabilities({
        files: { copyFolder: async () => {}, copyVaultFile: async () => {} },
        shell: { getPlatformCapabilities: async () => ({ os: "linux" }), openVaultFile: async () => {} },
        transport: { createFolder: async () => {}, hasEventStream: true },
    });
    assert.equal(vaultCaps.mode, "vault");
    assert.equal(vaultCaps.canCopyFolder, true);
    assert.equal(vaultCaps.canWatch, true);

    const state = createInitialExplorerState(STRATOMICON_UI, "win-1");
    assert.equal(bumpEntryMenuEpoch(state), 1);
    markDirtyWhileInactive(state);
    assert.equal(state.dirtyWhileInactive, true);
    setActiveVaultIdentity(state, "/home/stefan/Vault", 4);
    assert.equal(state.activeVaultPath, "/home/stefan/Vault");
    assert.equal(state.activeVaultEpoch, 4);
    setPendingFocusPath(state, "/home/stefan/Vault/notes.nom");
    assert.equal(state.pane.pendingFocusPath, "/home/stefan/Vault/notes.nom");
    setPendingFocusPath(state, "");
    assert.equal(state.pane.pendingFocusPath, null);
});

test("cached mountSettingsSurface still tracks cleanup for instance.dispose() without leaking shell listeners", async () => {
    const first = createMockPluginContext();
    let firstMountFn = null;
    first.context.shell.registerSettingsSection = (spec) => {
        firstMountFn = spec.mount;
        return () => {};
    };
    const firstHandle = await activate(first.context);
    const firstUnmount = firstMountFn(first.settingsHost);
    await new Promise((resolve) => setTimeout(resolve, 10));
    firstUnmount();
    firstHandle.dispose();

    // Second activation hits cachedSettingsSurfaceModule fast path; instance.dispose() alone must tear it down.
    const second = createMockPluginContext();
    let activeSubscriptions = 0;
    const origOn = second.context.shell.on;
    second.context.shell.on = (topic, handler) => {
        activeSubscriptions += 1;
        const off = origOn(topic, handler);
        let removed = false;
        return () => {
            if (!removed) {
                removed = true;
                activeSubscriptions -= 1;
                off();
            }
        };
    };
    let secondMountFn = null;
    second.context.shell.registerSettingsSection = (spec) => {
        secondMountFn = spec.mount;
        return () => {};
    };
    const secondHandle = await activate(second.context);
    secondMountFn(second.settingsHost);
    assert.equal(
        second.settingsHost.querySelector(".sf-settings-heading")?.textContent,
        "Files options",
        "cached Settings mount must render immediately"
    );
    assert.equal(activeSubscriptions > 0, true, "Settings surface must register shell listeners");

    secondHandle.dispose();
    assert.equal(
        second.settingsHost.children.length,
        0,
        "instance.dispose() must unmount cached Settings surface DOM"
    );
    assert.equal(
        activeSubscriptions,
        0,
        "instance.dispose() must unsubscribe all shell listeners of cached Settings surface"
    );
});

test("buildMenuActionHandlers without unified clipboard preserves legacy local copy and cut fallback parity", () => {
    const state = createInitialExplorerState(STRATOMICON_UI, "win-legacy");
    state.capabilities = {
        ...createDefaultVaultCapabilities(),
        canCopy: true,
        canCopyFolder: true,
        canMoveFolder: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
    };
    const fileEntry = createVirtualRows(1, "doc")[0].entry;
    const statuses = [];
    let selectionSyncs = 0;
    const handlers = buildMenuActionHandlers({
        adapter: /** @type {any} */ ({}),
        clipboard: null,
        fileOps: /** @type {any} */ ({ copyPath() {}, paste: async () => {} }),
        handleHidePlace: async () => {},
        handleOpenNewWindow: async () => null,
        handleTogglePin: async () => {},
        lifecycleSignal: new AbortController().signal,
        navigatePane: async () => {},
        notifyStatus: (message, tone) => statuses.push({ message, tone }),
        persistOption: async () => {},
        refreshAllPanes: async () => {},
        refreshPane: async () => "ok",
        refreshPlaces: async () => {},
        setShowHidden: async () => {},
        state,
        syncSelectionView: () => {
            selectionSyncs += 1;
        },
    });

    handlers.copyToClipboard([fileEntry]);
    assert.equal(state.clipboard.mode, "copy");
    assert.equal(state.clipboard.entries.length, 1, "legacy copyToClipboard must populate state.clipboard.entries");
    assert.equal(selectionSyncs, 1);

    handlers.cutToClipboard([fileEntry]);
    assert.equal(state.clipboard.mode, "cut");
    assert.deepEqual(state.clipboard.paths, [fileEntry.path], "legacy cutToClipboard must populate cut paths");
    assert.equal(selectionSyncs, 2);
    assert.equal(statuses.length, 2);
});

test("createPaneVirtualizer.setTotalCount toggles virtualization and observers cleanly across threshold", () => {
    const documentObject = new MockDocument();
    const scrollContainer = documentObject.createElement("div");
    scrollContainer.clientWidth = 640;
    scrollContainer.clientHeight = 310;
    const resizeObservers = [];
    class MockResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.disconnected = false;
            resizeObservers.push(this);
        }
        disconnect() {
            this.disconnected = true;
        }
        observe() {}
    }

    const renderedWindows = [];
    const virtualizer = createPaneVirtualizer({
        globalObject: { ResizeObserver: MockResizeObserver },
        onRenderWindow: (win) => renderedWindows.push(win),
        readBoundingRect: () => ({ bottom: 310, height: 310, left: 0, right: 640, top: 0, width: 640 }),
        scrollContainer,
        totalCount: 50,
        viewMode: "list",
    });

    assert.equal(virtualizer.isVirtualized(), false);
    assert.equal(resizeObservers.length, 0);
    virtualizer.updateWindow(true);
    assert.equal(renderedWindows[renderedWindows.length - 1].endIndex, 50);

    // Cross above VIRTUALIZE_THRESHOLD: must enable virtualization and attach scroll/resize observers.
    virtualizer.setTotalCount(VIRTUALIZE_THRESHOLD + 300);
    assert.equal(virtualizer.isVirtualized(), true, "crossing above threshold must enable virtualization");
    assert.equal(resizeObservers.length, 1, "crossing above threshold must attach ResizeObserver");
    virtualizer.updateWindow(true);
    const virtualRange = renderedWindows[renderedWindows.length - 1];
    assert.equal(virtualRange.endIndex < 100, true, "virtualized window must stay strictly bounded");

    scrollContainer.scrollTop = 32 + 200 * 31;
    scrollContainer.dispatchEvent({ type: "scroll" });
    assert.equal(
        renderedWindows[renderedWindows.length - 1].startIndex > 100,
        true,
        "attached scroll listener must advance rendered window after threshold upgrade"
    );

    // Cross back below VIRTUALIZE_THRESHOLD: must disable virtualization and disconnect observer.
    virtualizer.setTotalCount(40);
    assert.equal(virtualizer.isVirtualized(), false, "dropping below threshold must disable virtualization");
    assert.equal(resizeObservers[0].disconnected, true, "dropping below threshold must disconnect ResizeObserver");
    virtualizer.updateWindow(true);
    assert.equal(renderedWindows[renderedWindows.length - 1].endIndex, 40);

    virtualizer.dispose();
});

test("ui/domain/ modules keep zero upward runtime imports into adapters, ops, views, or shell", () => {
    const domainDir = path.join(REPOSITORY_ROOT, "ui", "domain");
    const files = fs.readdirSync(domainDir).filter((name) => name.endsWith(".js"));
    const runtimeImportRe = /(?:(?:import|export)\s+[\s\S]*?\s+from\s+|import\s*\(\s*)["'](\.[^"']+)["']/g;
    const violations = [];
    for (const fileName of files) {
        const relPath = `ui/domain/${fileName}`;
        const clean = stripJsComments(fs.readFileSync(path.join(domainDir, fileName), "utf8"));
        let match = runtimeImportRe.exec(clean);
        while (match !== null) {
            const target = path.posix.normalize(path.posix.join("ui/domain", match[1]));
            if (!target.startsWith("ui/domain/")) {
                violations.push(`${relPath} -> ${target}`);
            }
            match = runtimeImportRe.exec(clean);
        }
        runtimeImportRe.lastIndex = 0;
    }
    assert.deepEqual(violations, [], `ui/domain/ must not import higher layers: ${violations.join(", ")}`);
});

test("compressEntries and renameEntries block re-entrant double modal spawns while loading or open", async () => {
    const documentObject = new MockDocument();
    const abortController = new AbortController();
    const state = createInitialExplorerState(STRATOMICON_UI, "win-reentry");
    state.capabilities = {
        ...createDefaultVaultCapabilities(),
        canCompress: true,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
    };
    state.navigation.location = createExplorerLocation({ kind: "directory", path: "/home/stefan/photos" }, "~");
    const rows = createVirtualRows(2, "shot");
    state.pane.entries = rows.map((row) => row.entry);

    let customModalCount = 0;
    const pendingResolvers = [];
    const overlays = {
        choose: async () => null,
        closePopover() {},
        confirm: async () => false,
        dispose() {},
        isModalOpen: () => pendingResolvers.length > 0,
        isPopoverOpen: () => false,
        prompt: async () => null,
        showCustomModal() {
            customModalCount += 1;
            let closed = false;
            const handle = {
                close() {
                    closed = true;
                },
            };
            pendingResolvers.push(() => {
                if (!closed) {
                    closed = true;
                }
            });
            return handle;
        },
        showPopover() {},
        showShortcutsModal() {},
    };

    const ops = createFileOperations({
        adapter: /** @type {any} */ ({
            compressEntries: async () => {},
            listDirectory: async () => ({ entries: state.pane.entries, parentPath: "/home/stefan", path: "/home/stefan/photos", truncated: false }),
            renameEntry: async () => null,
        }),
        documentObject,
        globalObject: {},
        lifecycleSignal: abortController.signal,
        navigatePane: async () => {},
        notifyStatus: () => {},
        overlays: /** @type {any} */ (overlays),
        refreshAllPanes: async () => {},
        shell: /** @type {any} */ ({ emit: async () => {} }),
        state,
    });

    // Trigger compressEntries twice synchronously before first modal closes.
    void ops.compressEntries([rows[0].entry]);
    void ops.compressEntries([rows[0].entry]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(customModalCount, 1, "re-entrant compressEntries must open only one modal");

    // Reset modal state and trigger batch renameEntries twice synchronously.
    pendingResolvers.length = 0;
    customModalCount = 0;
    void ops.renameEntries([rows[0].entry, rows[1].entry]);
    void ops.renameEntries([rows[0].entry, rows[1].entry]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(customModalCount, 1, "re-entrant renameEntries must open only one modal");
    abortController.abort();
});

test("tryReuseVirtualizedView does not reuse stale globalObject observers across host context switches", () => {
    const documentObject = new MockDocument();
    const scrollContainer = documentObject.createElement("div");
    const host = documentObject.createElement("div");
    scrollContainer.clientWidth = 960;
    scrollContainer.clientHeight = 360;
    scrollContainer.appendChild(host);
    documentObject.body.appendChild(scrollContainer);

    let observerA = 0;
    let observerB = 0;
    class ObserverA {
        constructor() { observerA += 1; }
        disconnect() {}
        observe() {}
        unobserve() {}
    }
    class ObserverB {
        constructor() { observerB += 1; }
        disconnect() {}
        observe() {}
        unobserve() {}
    }

    const abortController = new AbortController();
    const thumbnailService = createExplorerThumbnailService({
        context: {
            thumbnails: createMockThumbnailsApi({
                async request() {
                    return { animated: false, mimeType: "image/png", release() {}, status: "ready", url: "blob:null/test" };
                },
            }),
        },
        lifecycleSignal: abortController.signal,
    });
    const baseModel = {
        canGoBack: false,
        canGoForward: false,
        canGoUp: true,
        capabilities: { ...createDefaultVaultCapabilities(), homeLabel: "~", homePath: "/home/stefan", mode: "system" },
        cursorId: null,
        cutPaths: new Set(),
        editingAddress: false,
        location: createExplorerLocation({ kind: "directory", path: "/home/stefan/photos" }, "~"),
        searchOpen: false,
        searchQuery: "",
        selectedIds: new Set(),
        sortBy: "name",
        sortDirection: "asc",
        thumbnailService,
        truncated: false,
        viewMode: "list",
        visibleRows: createVirtualRows(240, "img"),
    };

    renderListView(
        documentObject,
        STRATOMICON_UI,
        host,
        { ...baseModel, globalObject: { IntersectionObserver: ObserverA } },
        1700000000000,
        scrollContainer
    );
    assert.equal(observerA, 1);

    renderListView(
        documentObject,
        STRATOMICON_UI,
        host,
        { ...baseModel, globalObject: { IntersectionObserver: ObserverB } },
        1700000001000,
        scrollContainer
    );
    assert.equal(observerB, 1, "changing globalObject must recreate observer instead of reusing stale one");

    disposePaneVirtualizer(host);
    thumbnailService.dispose();
    abortController.abort();
});

test("ui/domain/ has zero DOM query or non-virtualizer scroll mutations and fs_adapter_system_codec does not import fs_adapter_vault*", () => {
    const domainDir = path.join(REPOSITORY_ROOT, "ui", "domain");
    assert.equal(
        fs.existsSync(path.join(domainDir, "file_browser_transfer_hit_test.js")),
        false,
        "file_browser_transfer_hit_test.js must be moved out of ui/domain/ into ui/shell/"
    );
    assert.equal(
        fs.existsSync(path.join(REPOSITORY_ROOT, "ui", "shell", "file_browser_transfer_hit_test.js")),
        true,
        "ui/shell/file_browser_transfer_hit_test.js must exist"
    );

    const domQueryRe =
        /\b(?:querySelector|querySelectorAll|elementFromPoint|getElementById|getElementsBy\w+|closest|scrollIntoView|getBoundingClientRect)\s*\(/;
    const scrollMutationRe = /\.(?:scrollTop|scrollLeft)\s*=/;
    const files = fs.readdirSync(domainDir).filter((name) => name.endsWith(".js"));
    const violations = [];
    for (const fileName of files) {
        const relPath = `ui/domain/${fileName}`;
        const clean = stripJsComments(fs.readFileSync(path.join(domainDir, fileName), "utf8"));
        if (domQueryRe.test(clean)) {
            violations.push(`${relPath}: forbidden DOM query/layout call`);
        }
        if (fileName !== "file_browser_virtualizer.js" && scrollMutationRe.test(clean)) {
            violations.push(`${relPath}: forbidden scroll mutation`);
        }
    }
    assert.deepEqual(violations, [], `ui/domain/ purity violations: ${violations.join(", ")}`);

    const systemCodecPath = path.join(REPOSITORY_ROOT, "ui", "adapters", "fs_adapter_system_codec.js");
    const systemCodecClean = stripJsComments(fs.readFileSync(systemCodecPath, "utf8"));
    assert.equal(
        /fs_adapter_vault/.test(systemCodecClean),
        false,
        "fs_adapter_system_codec.js must not import fs_adapter_vault*.js"
    );
});

test("mountExplorerWindowSurface separates renderPaneOnly from drawer mounts and avoids redundant chrome passes", async () => {
    const { mountExplorerWindowSurface } = await import("../ui/shell/file_browser_shell_surfaces.js");
    const documentObject = new MockDocument();
    const state = createInitialExplorerState(STRATOMICON_UI, "win-mount-perf");
    const windowContainer = documentObject.createElement("div");
    const leftContainer = documentObject.createElement("div");
    const rightContainer = documentObject.createElement("div");

    let paneOnlyCalls = 0;
    let chromeOnlyCalls = 0;
    const abortController = new AbortController();
    const mounted = mountExplorerWindowSurface({
        controller: /** @type {any} */ ({
            actions: { cancelActiveOperation() {}, menuActions: {} },
            canGoBack: () => false,
            canGoForward: () => false,
            canGoUp: () => false,
            captureCloseState: () => ({}),
            clearStatusFeedback() {},
            clipboard: null,
            isInteractionBlocked: () => false,
        }),
        documentObject,
        dragController: /** @type {any} */ ({ beginDrag() {}, shouldSuppressClick: () => false }),
        globalObject: {},
        renderChromeOnly: () => {
            chromeOnlyCalls += 1;
        },
        renderPaneOnly: () => {
            paneOnlyCalls += 1;
        },
        shell: /** @type {any} */ ({}),
        state,
        windowContext: /** @type {any} */ ({
            container: windowContainer,
            signal: abortController.signal,
            windowId: "win-mount-perf",
            windowShell: {
                registerDrawerView(side, spec) {
                    return spec.mount(side === "left" ? leftContainer : rightContainer);
                },
            },
        }),
    });

    assert.equal(paneOnlyCalls, 1, "mountWindowPane must invoke renderPaneOnly exactly once");
    assert.equal(chromeOnlyCalls, 0, "mountExplorerWindowSurface must render each drawer independently without redundant renderChromeOnly passes");
    assert.equal(leftContainer.children.length, 1, "Left drawer must mount and render on its own mount");
    assert.equal(rightContainer.children.length, 1, "Right drawer must mount and render on its own mount");
    mounted.cleanup();
});
