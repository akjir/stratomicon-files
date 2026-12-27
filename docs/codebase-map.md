# Stratomicon Files Codebase Map

Quick-orientation index for documentation, runtime package files, explorer modules, scripts, and tests. Keep synchronized when adding or moving modules.

## 1. Documentation (`docs/`)

- `docs/architecture.md`: Desktop architecture, host-provided 7-namespace `context.ui` (`stratomicon-ui`), `STRAT-PLUGIN 0.4.0` Tile App Shell + external `IframeSandbox` flow, DAG, packaging parity, and remaining open boundaries.
- `docs/codebase-map.md`: This file.
- `docs/decisions/0001-desktop-explorer-and-host-boundaries.md`: ADR recording confirmed decisions (desktop System-FS spec + Vault fallback, WASM removal, standalone UI kit incubation, dual Inspector + SVG placeholders).
- `docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md`: ADR recording adoption of `STRAT-PLUGIN 0.3.0`, desktop host permissions (`system_fs:*`, `os:launch`), `High (Host access)` risk policy, and Linux MIME lookup fix.
- `docs/decisions/0003-host-provided-stratomicon-ui.md`: ADR recording migration of `ui/kit/` into Stratomicon (`frontend/stratomicon-ui/` + deeply frozen `context.ui`) and removal of `ui/kit/` from `stratomicon-files`.
- `docs/decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md`: ADR recording adoption of `STRAT-PLUGIN 0.4.0` Tile App Shell (`window` + `settings`, `window_mode single`, `placement top`), external `IframeSandbox` (`plugin-bridge/1`) lazy isolation, plugin-owned dual-pane workspace + floating context menu, `stratomicon-files::config`, `Ctrl+[`/`Ctrl+]`, and `shell.openVaultFile`.
- `docs/specs/plugin-contract.md`: Normative `0.1.0` contract for `plugin.nom`, `rulesets/config.nom`, path security, Tile App Shell window/drawer/settings integration, and UI behavior.
- `docs/specs/stratomicon-host-api-extensions.md`: Reference specification for Stratomicon Core / Tauri Host (`context.systemFs`, `system_fs:*`, `os:launch`) and Tile App Shell (`windowShell`, `IframeSandbox` `plugin-bridge/1`, `context.state`, 7-namespace `context.ui`) consumed in `STRAT-PLUGIN 0.4.0`.
- `docs/guides/development.md`: Testing, `.nomp` packaging, local Stratomicon installation, and manual verification walkthrough.

## 2. Runtime Package Root

- `plugin.nom`: `NOM Base 1.0.0` / `STRAT-PLUGIN 0.4.0` external plugin manifest (`id stratomicon-files`, `version 0.1.0`, `origin external`, zero WASM, 2 UI slots: `files-browser` `window` + `files-settings` `settings`, Vault + desktop System-FS permissions).
- `rulesets/config.nom`: `STRAT-RULESET 0.5.0` schema for `stratomicon-files::config` (`sort_by`, `sort_direction`, `folders_first`, `view_mode`, `show_hidden`, `start_split`, `restore_session`, `session_split`, `session_left_path`, `session_right_path`, `pinned_paths`, `hidden_places`).
- `ui/`: Pure vanilla ES-module frontend and scoped stylesheet served directly from directory or `.nomp` package (36 runtime files total).

## 3. Explorer Domain, Adapters, and Tile Shell Views (`ui/`)

Shared UI kit modules (`components.js`, `dom_helpers.js`, `theme_helpers.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`, `stratomicon-ui.css`) live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected via frozen 7-namespace `context.ui` (`STRAT-UIKIT 0.1.0-draft`).

- `ui/file_browser_paths.js`: Vault and Windows/Linux system path security validators, `UiWorkspaceLocation` path extraction (`getLocationPath`), `extractBasename`, breadcrumbs, parent/join helpers, duplicate naming, control/BiDi stripping.
- `ui/file_browser_ui_helpers.js`: Shared UI micro-helpers (`WeakMap`-cached `getExplorerStyleScope`, `EMPTY_STRING_SET`, `getFirstElementChild`, `isPointInPositiveRect`, `resolveEventElement`).
- `ui/file_browser_virtualizer.js`: Windowed virtualization (>200 rows) geometry, responsive 2D Grid column/delta math, viewport-scaled `PageUp`/`PageDown` stepping, container measurement, and lifecycle-managed pane virtualizer controller.
- `ui/file_browser_workspace.js`: Plugin-owned pure dual-pane (`left`/`right`) split, per-pane tabs, history, per-entry focus state (`getHistoryState`/`setHistoryState`), cross-pane tab moves, empty-pane collapse with right-to-left promotion, and versioned JSON codec (`serializeSplitWorkspace`/`hydrateSplitWorkspace`).
- `ui/file_browser_sort.js`: File-category classification, natural five-mode directional sorting (`name`, `kind`, `newest`, `oldest`, `size`, `asc`/`desc`, `foldersFirst`), `ext:` search parsing and root-relative filtering, search/Recents display subpaths, and zero-regex `<mark>` highlight segmentation.
- `ui/file_browser_navigation_helpers.js`: Incremental type-ahead filename jump controller, desktop/vault address-bar `Tab`/`Shift+Tab` directory completion, pinned-folder drag reordering, mode-scoped path compatibility checks, and session restore planning.
- `ui/file_browser_model.js`: `WINDOW_SLOT_ID`/`WINDOW_TYPE_ID` constants, explorer location/tab-state/history-focus helpers, selection byte summaries (`computeSelectionByteSummary`), config normalizer (including `sortDirection` and session keys), formatters, and explicit re-exports of path and sort helpers.
- `ui/file_icons.js`: Safe-DOM monochrome UI icons and Folio-style SVG preview placeholders (folder silhouettes and extension-badged file cards).
- `ui/file_browser_context_menu.js`: Safe-DOM in-iframe floating context menu controller supporting cascading submenus (`Open with >`), keyboard navigation, viewport clamping, outside-click dismissal, and shortcut suspension (`isOpen()`).
- `ui/fs_adapter_vault_ops.js`: Vault v1 single-entry copy/move/delete mutations, `createRawTextFile` preference with `saveRawTextFile` fallback, conflict-policy enforcement (`fail`, `skip`, `rename`, `overwrite`), single-pass sibling child indexing, and UTF-8 text decoding guards.
- `ui/fs_adapter_vault.js`: Stratomicon Vault fallback adapter with async `getPlatformCapabilities`/`getVaultSnapshot`, `shell.openVaultFile`, explicit Vault `openExternally`, `plugin-bridge/1` watch support, and gated `canReveal`.
- `ui/fs_adapter_system_codec.js`: Desktop System-FS payload normalization, path validation, archive target resolution, and batch-outcome classification helpers.
- `ui/fs_adapter.js`: Dual-mode adapter selector and desktop `context.systemFs` adapter with async `getPlatformCapabilities` (`os` field).
- `ui/file_browser_menus.js`: Context menu builders (folder, file with Vault `Open` + `Open externally`, empty pane, Trash, sidebar place, tab, search/Recents `Open containing folder`) and Keyboard Shortcuts catalog (`Ctrl+[` / `Ctrl+]`, `Ctrl+L`).
- `ui/file_browser_inspector_view.js`: Shared Details + SVG Placeholder Inspector renderer (`columns` mode, Right drawer, `Space` preview).
- `ui/file_browser_pane_content.js`: Indexed List/Expandable-Tree (with sticky clickable `Name`/`Size`/`Modified` column headers), Grid, and Columns content renderers, windowed virtualization (>200 rows), search/Recents subpaths with safe `<mark>` highlights, entry state indicators/badges (`hidden`, `symlink`, `executable`, `readonly`), `O(delta)` selection DOM sync, `O(1)` cursor scroll targeting, and `O(1)` scroll-container resolution.
- `ui/file_browser_pane_view.js`: Per-pane in-window `.sf-tabbar` strip (`renderPaneTabs`), pathbar, inline search strip, Trash and truncation banners, Grid/page geometry queries, and top-level pane renderer.
- `ui/file_browser_chrome_view.js`: Grouped Left drawer (`HOME`, `PINNED` with drag-to-pin/reorder drop zones, `DEVICES`, `VIEWS`), sticky Left footer (`?`, view cycle, Sort popover with direction toggle), Right drawer host, and Settings card (host-managed session-state status note when `context.state` is present, or legacy `Restore last session` toggle fallback).
- `ui/file_browser_state.js`: Monomorphic explorer and pane runtime state factories, shared `createExplorerWorkspaceOptions`, `O(1)` visible-row indexing (`indexVisibleRows`, `findVisibleEntry`, `getVisibleRowIds`, single-selection `getSelectedEntries`), navigation rollback snapshots, transient cache trimming (`trimPaneRuntimeCaches`), and focus-path resolution.
- `ui/file_browser_session.js`: Config loading/persistence, sidebar place/pin array mutations (pin, unpin, hide, drag-to-pin, drag-reorder), directory verification (`verifyDirectoryExists`), host-dirty signaling (`scheduleSessionPersist`), and legacy `config.nom` startup session restore fallback.
- `ui/file_browser_workspace_state.js`: Per-vault `context.state` (`STRAT-PLUGIN-020`) provider: `captureExplorerWorkspaceState` with progressive `< 64 KiB` UTF-8 compaction, `clampSplitRatio`, deduplicated bounded-concurrency directory verification, `hydrateSplitWorkspace` reconciliation, and `resetExplorerWorkspaceState`.
- `ui/file_browser_transfer.js`: Batch transfer partitioning, sequential Replace / Skip / Keep both conflict coordinator (Trash-before-replace on desktop System-FS, permanent overwrite fallback, Vault parity), Undo filtering, and status formatting.
- `ui/file_browser_ops_helpers.js`: Bounded undo/redo stack controller, Quick Preview modal renderer, chunked external-drop statting, and file-operation validation/grouping helpers.
- `ui/file_browser_ops.js`: File creation, rename, open (`openEntry` + Vault `openEntryExternally`), move/copy transfer, paste, duplicate, Trash, permanent delete, compress, multi-path copy, and opposite-pane transfer commands.
- `ui/file_browser_loader.js`: Directory, bounded-concurrency expanded subtree, debounced search, inspector Open With apps, and OS watch loader.
- `ui/file_browser_menu_actions.js`: Context-menu command handler table (including `Open containing folder` and `openEntryExternally`), local `contextMenu` controller triggers, and spatial right-pane external file drop resolution.
- `ui/file_browser_actions.js`: UI action handlers (selection, address bar editing and `Tab`/`Shift+Tab` completion, drag/external drops including sidebar pin/reorder, sort field/column/direction and view persistence, inline tree expand/collapse, and search toggles).
- `ui/file_browser_controller.js`: Workspace controller coordinating `fsAdapter`, navigation rollback, in-window split/tab/ratio lifecycle, `shell.notify` + in-window status feedback/Undo, `captureCloseState`/`restoredState`, vault resets, host `context.state` provider registration, legacy session fallback, and `trimMemory()` cache trimming.
- `ui/file_browser_shortcuts.js`: Folio and Norton Commander keyboard shortcut bindings (`Ctrl+[` / `Ctrl+]` Back/Forward, `Ctrl+L` address bar, 2D Grid arrows, viewport-scaled `PageUp`/`PageDown`, List tree `Shift+ArrowRight`/`Shift+ArrowLeft`, `Ctrl+R`, `Ctrl+Alt+N`, `Ctrl+Shift+Enter`, `Ctrl+Tab`/`Ctrl+Shift+Tab`, multi-path `Ctrl+Shift+C`), incremental type-ahead dispatch, and window/visibility/modal/menu/control guards.
- `ui/file_browser_interactions.js`: Delegated pane and `.sf-tabbar` listeners (tab select/close/middle-click/contextmenu/new-tab, mouse Back/Forward buttons), marquee rectangle loop, and cross-pane/sidebar/pin-reorder/Trash drop target hit-testing.
- `ui/file_browser_shell_events.js`: Reactive Core and Tile App Shell event subscriptions (`core:*`, scope-filtered `core:config:changed`, `session-state:changed`, and bi-directional `${pluginId}:config-updated`) plus vault-transition tracking (`resolveVaultTransition`).
- `ui/file_browser_shell_surfaces.js`: Tile Window mount (`.sf-window-shell`, `.sf-split-shell`, draggable/keyboard `.sf-split-gutter`, `.sf-status-bar`), `windowShell.registerDrawerView("left" | "right")`, deduplicated `windowShell` header updates, `windowShell.onExternalFileDrop`, `windowShell.onCaptureCloseState`, `shell.registerCommand`, and isolated `mountStandaloneSettingsSurface`.
- `ui/stratomicon-files.js`: Tile App Shell `activate(context)` entrypoint validating 7-namespace `context.ui`, lazily registering `files-browser` window and `files-settings` section, exporting `trimPluginMemory()`, handling `visibilitychange` deferred cache trimming and dirty re-hydration, and linking `context.signal` + `windowContext.signal` to idempotent `dispose()`.
- `ui/stratomicon-files.css`: Scoped `.sf-*` Folio-aligned styles (window shell, split gutter, tab strips, drawers, status bar, context menu, views) using Stratomicon Tier 2 CSS custom properties only (shared `.skit-*` styles come from Stratomicon's `stratomicon-ui.css`).

## 4. Tooling, Type Contracts, and Tests

- `jsconfig.json`, `types/stratomicon-plugin.d.ts`: Static JSDoc/TS ambient contracts mirroring Stratomicon `0.4.0` Tile App Shell (`WindowShellApi`, `WindowMountContext`, `ShellCommandSpec`, async `PlatformCapabilities`/`VaultSnapshot`, `PluginFilesApi.createRawTextFile`, `PluginStateApi`, `SystemFsHostApi`, and 7-namespace `StratomiconUiApi`).
- `stratomicon-files.code-workspace`: Project editor settings, hygiene defaults, search/watcher exclusions, verification/packaging tasks, and Node test debug launch configurations (kept in sync by `scripts/check-rules.py`).
- `scripts/check-rules.py`: Automated hygiene, SPDX header, `AGENTS.md` budget, ES-module DAG cycle detection, forbidden sink, size advisory, and `stratomicon-files.code-workspace` parity checker.
- `scripts/pack-plugin.sh`: Deterministic `.nomp` archive builder under `dist/plugins/` with `STRAT-PLUGIN 0.4.0` bounds checks and SHA-256 reporting.
- `scripts/verify.sh`: Unified verification runner (`--fast` and full gates).
- `tests/helpers/stratomicon_ui.mjs`: Resolves and imports Stratomicon's real 7-namespace `STRATOMICON_UI` from `STRATOMICON_UI_PATH` or sibling `../stratomicon/frontend/stratomicon-ui/index.js`.
- `tests/helpers/mock_dom.mjs`: Shared Mock DOM and mocked Tile App Shell `ShellPluginContext` (`mountWindow`, `unmountWindow`, `mountSettings`, `windowShell` drawers/header/captureCloseState/externalDrop, `registerCommand`, `notify`, `openVaultFile`, async `getPlatformCapabilities`/`getVaultSnapshot`, `files.createRawTextFile`, host `context.ui`, optional `context.state`, optional `systemFs`).
- `tests/file_browser_workspace.test.mjs`: Unit tests for plugin-owned dual-pane tabs, history/focus state, cross-pane moves, right-to-left promotion, and serialization/hydration codec.
- `tests/file_browser_context_menu.test.mjs`: Unit tests for in-iframe safe-DOM floating context menu, cascading submenus, keyboard navigation, Escape/outside-click dismissal, and viewport clamping.
- `tests/file_browser_model.test.mjs`: Path security, breadcrumbs, `ext:` search, natural directional sorting, search/Recents display subpaths, highlight segmentation, selection byte summary, config normalization, formatters, and SVG placeholder tests.
- `tests/file_browser_navigation_helpers.test.mjs`: Incremental type-ahead jump, desktop/vault address-bar `Tab` completion, pinned-folder drag reordering, mode path compatibility, and session restore planning tests.
- `tests/file_browser_virtualizer.test.mjs`: Windowed virtualization (>200 rows) geometry, responsive 2D Grid column/delta math, viewport-scaled page stepping, container measurement, and virtualizer lifecycle teardown tests.
- `tests/file_browser_workspace_state.test.mjs`: Host `context.state` snapshot compaction (`< 64 KiB`), async directory reconciliation, split-ratio persistence, config-scope filtering, vault-transition tracking, lazy Settings iframe isolation, and real Stratomicon Tile Shell `createShellHost` + `IframeSandbox` (`plugin-bridge/1`) restart persistence round-trip tests.
- `tests/fs_adapter.test.mjs`: Vault v1 fallback projection, external `plugin-bridge/1` async RPCs (`createRawTextFile`, `openVaultFile`, gated reveal), and desktop `context.systemFs` adapter tests.
- `tests/file_browser_ops_and_menus.test.mjs`: Unit tests for context menus (including Vault `Open` + `Open externally`), conflict-aware transfers, file mutations, and Undo/Redo invariants.
- `tests/file_browser_views.test.mjs`: Unit tests for Details Inspector, Left sidebar/footer/Settings chrome, and List/Grid/Columns pane rendering.
- `tests/file_browser_lifecycle_hardening.test.mjs`: Lifecycle rollback, vault switch/close isolation, async watch/epoch races, shortcut/blur/hidden-window guards, marquee selection, gutter keyboard resize, bi-directional Settings sync, and drop-target geometry tests.
- `tests/shell_lifecycle.test.mjs`: Tile Window + Left/Right drawer + standalone Settings lifecycle, in-window vertical split, Norton Commander `F6` move, cross-pane drag-and-drop, close-state restore, modals/popovers/cascading context menus, Trash/Open With, XSS inertness, `trimPluginMemory()`, and `dispose()` tests.
- `tests/package_parity.test.mjs`: `plugin.nom` (`0.4.0`), `rulesets/config.nom` (`stratomicon-files::config`), deterministic `.nomp` ZIP, unpacked SHA-256 parity, and `stratomicon-files.code-workspace` tooling drift tests.

## 5. Vertical-Slice Change Checklists

### Adding a Persisted Plugin Option

1. Declare the option field in `rulesets/config.nom` (`stratomicon-files::config`).
2. Add option constant and normalization in `ui/file_browser_model.js`, setter in `ui/file_browser_actions.js`, and Settings UI control in `ui/file_browser_chrome_view.js` + `ui/file_browser_shell_surfaces.js`.
3. Add tests in `tests/file_browser_model.test.mjs` and `tests/file_browser_lifecycle_hardening.test.mjs`, update `docs/specs/plugin-contract.md`, and run `./scripts/verify.sh`.

### Adding a New Host System-FS Capability

1. Document the method, DTO, and permission in `docs/specs/stratomicon-host-api-extensions.md` and `types/stratomicon-plugin.d.ts`.
2. Wire the System-FS call in `ui/fs_adapter.js` and capability-gated fallback in `ui/fs_adapter_vault.js`.
3. Expose the action in `ui/file_browser_ops.js`, `ui/file_browser_actions.js`, and `ui/file_browser_menus.js`, add tests in `tests/fs_adapter.test.mjs` and `tests/shell_lifecycle.test.mjs`, and run `./scripts/verify.sh`.
