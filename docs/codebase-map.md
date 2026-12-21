# Stratomicon Files Codebase Map

Quick-orientation index for documentation, runtime package files, explorer modules, scripts, and tests. Keep synchronized when adding or moving modules.

## 1. Documentation (`docs/`)

- `docs/architecture.md`: Desktop architecture, host-provided `context.ui` (`stratomicon-ui`), dual-mode System-FS/Vault flow, DAG, packaging parity, and remaining open boundaries.
- `docs/codebase-map.md`: This file.
- `docs/decisions/0001-desktop-explorer-and-host-boundaries.md`: ADR recording confirmed decisions (desktop System-FS spec + Vault fallback, WASM removal, standalone UI kit incubation, dual Inspector + SVG placeholders).
- `docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md`: ADR recording adoption of `STRAT-PLUGIN 0.3.0`, desktop host permissions (`system_fs:*`, `os:launch`), `High (Host access)` risk policy, and Linux MIME lookup fix.
- `docs/decisions/0003-host-provided-stratomicon-ui.md`: ADR recording migration of `ui/kit/` into Stratomicon (`frontend/stratomicon-ui/` + deeply frozen `context.ui`) and removal of `ui/kit/` from `stratomicon-files`.
- `docs/specs/plugin-contract.md`: Normative `0.1.0` contract for `plugin.nom`, `rulesets/config.nom`, path security, App Shell slot integration, and UI behavior.
- `docs/specs/stratomicon-host-api-extensions.md`: Reference specification for Stratomicon Core / Tauri Host (`context.systemFs`, `system_fs:*`, `os:launch`) and App Shell (`context_menu.js` submenus, Shell dialogs/popovers, icons, `onExternalFileDrop`) implemented in `STRAT-PLUGIN 0.3.0`.
- `docs/guides/development.md`: Testing, `.nomp` packaging, local Stratomicon installation, and manual verification walkthrough.

## 2. Runtime Package Root

- `plugin.nom`: `NOM Base 1.0.0` / `STRAT-PLUGIN 0.3.0` external plugin manifest (`id stratomicon-files`, `version 0.1.0`, `origin external`, zero WASM, `tabs true`, 7 UI slots, Vault + desktop System-FS permissions).
- `rulesets/config.nom`: `STRAT-RULESET 0.5.0` schema for `stratomicon-files_config` (`sort_by`, `sort_direction`, `folders_first`, `view_mode`, `show_hidden`, `start_split`, `restore_session`, `session_split`, `session_left_path`, `session_right_path`, `pinned_paths`, `hidden_places`).
- `ui/`: Pure vanilla ES-module frontend and scoped stylesheet served directly from directory or `.nomp` package.

## 3. Explorer Domain, Adapters, and App Shell Views (`ui/`)

Shared UI kit modules (`components.js`, `dom_helpers.js`, `theme_helpers.js`, `split_workspace.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`, `stratomicon-ui.css`) live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected via frozen 8-namespace `context.ui` (`STRAT-UIKIT 0.1.0-draft`).

- `ui/file_browser_paths.js`: Vault and Windows/Linux system path security validators, `UiWorkspaceLocation` path extraction (`getLocationPath`), `extractBasename`, breadcrumbs, parent/join helpers, duplicate naming, control/BiDi stripping.
- `ui/file_browser_ui_helpers.js`: Shared UI micro-helpers (`WeakMap`-cached `getExplorerStyleScope`, `EMPTY_STRING_SET`, `getFirstElementChild`, `isPointInPositiveRect`, `resolveEventElement`).
- `ui/file_browser_virtualizer.js`: Windowed virtualization (>200 rows) geometry, responsive 2D Grid column/delta math, viewport-scaled `PageUp`/`PageDown` stepping, container measurement, and lifecycle-managed pane virtualizer controller.
- `ui/file_browser_sort.js`: File-category classification, natural five-mode directional sorting (`name`, `kind`, `newest`, `oldest`, `size`, `asc`/`desc`, `foldersFirst`), `ext:` search parsing and root-relative filtering, search/Recents display subpaths, and zero-regex `<mark>` highlight segmentation.
- `ui/file_browser_navigation_helpers.js`: Incremental type-ahead filename jump controller, desktop/vault address-bar `Tab`/`Shift+Tab` directory completion, pinned-folder drag reordering, mode-scoped path compatibility checks, and session restore planning.
- `ui/file_browser_model.js`: Explorer location/tab-state/history-focus helpers (`createExplorerLocation`, `createExplorerTabState`, `cloneExplorerTabState`, `getExplorerTabState`, `getTabFocusPath`, `setTabFocusPath`), selection byte summaries (`computeSelectionByteSummary`), config normalizer (including `sortDirection` and session keys), formatters, and explicit re-exports of path and sort helpers.
- `ui/file_icons.js`: Safe-DOM monochrome UI icons and Folio-style SVG preview placeholders (folder silhouettes and extension-badged file cards).
- `ui/fs_adapter_vault_ops.js`: Vault v1 single-entry copy/move/delete mutations, conflict-policy enforcement (`fail`, `skip`, `rename`, `overwrite`), single-pass sibling child indexing, and UTF-8 text decoding guards.
- `ui/fs_adapter_vault.js`: Stratomicon Vault v1 directory projection fallback adapter.
- `ui/fs_adapter_system_codec.js`: Desktop System-FS payload normalization, path validation, archive target resolution, and batch-outcome classification helpers.
- `ui/fs_adapter.js`: Dual-mode adapter selector and desktop `context.systemFs` adapter.
- `ui/file_browser_menus.js`: Context menu builders (folder, file, empty pane, Trash, sidebar place, tab, search/Recents `Open containing folder`) and Keyboard Shortcuts catalog.
- `ui/file_browser_inspector_view.js`: Shared Details + SVG Placeholder Inspector renderer (`columns` mode, `right_panel`, `Space` preview).
- `ui/file_browser_pane_content.js`: Indexed List/Expandable-Tree (with sticky clickable `Name`/`Size`/`Modified` column headers), Grid, and Columns content renderers, windowed virtualization (>200 rows), search/Recents subpaths with safe `<mark>` highlights, entry state indicators/badges (`hidden`, `symlink`, `executable`, `readonly`), `O(delta)` selection DOM sync, `O(1)` cursor scroll targeting, and `O(1)` scroll-container resolution.
- `ui/file_browser_pane_view.js`: Per-pane pathbar, inline search strip, Trash and truncation banners, Grid/page geometry queries, and top-level pane renderer.
- `ui/file_browser_chrome_view.js`: Grouped Left panel (`HOME`, `PINNED` with drag-to-pin/reorder drop zones, `DEVICES`, `VIEWS`), Left footer (`?`, view cycle, Sort popover with direction toggle), Right panel host, and Settings card (host-managed session-state status note when `context.state` is present, or legacy `Restore last session` toggle fallback).
- `ui/file_browser_state.js`: Monomorphic explorer and pane runtime state factories, shared `createExplorerWorkspaceOptions`, `O(1)` visible-row indexing (`indexVisibleRows`, `findVisibleEntry`, `getVisibleRowIds`, single-selection `getSelectedEntries`), tab/move rollback snapshots, transient cache trimming (`trimPaneRuntimeCaches`), and focus-path resolution.
- `ui/file_browser_session.js`: Config loading/persistence, sidebar place/pin array mutations (pin, unpin, hide, drag-to-pin, drag-reorder), directory verification (`verifyDirectoryExists`), host-dirty signaling (`scheduleSessionPersist`), and legacy `config.nom` startup session restore fallback.
- `ui/file_browser_workspace_state.js`: Per-vault `context.state` (`STRAT-PLUGIN-020`) provider: `captureExplorerWorkspaceState` with progressive `< 64 KiB` UTF-8 compaction, `clampSplitRatio`, deduplicated bounded-concurrency directory verification, `hydrateSplitWorkspace` reconciliation, and `resetExplorerWorkspaceState`.
- `ui/file_browser_transfer.js`: Batch transfer partitioning, sequential Replace / Skip / Keep both conflict coordinator (Trash-before-replace on desktop System-FS, permanent overwrite fallback, Vault parity), Undo filtering, and status formatting.
- `ui/file_browser_ops_helpers.js`: Bounded undo/redo stack controller, Quick Preview modal renderer, chunked external-drop statting, and file-operation validation/grouping helpers.
- `ui/file_browser_ops.js`: File creation, rename, move/copy transfer, paste, duplicate, Trash, permanent delete, compress, multi-path copy, and opposite-pane transfer commands.
- `ui/file_browser_loader.js`: Directory, bounded-concurrency expanded subtree, debounced search, inspector Open With apps, and OS watch loader.
- `ui/file_browser_menu_actions.js`: Context-menu command handler table (including `Open containing folder`) and entry/empty-pane/sidebar-place/tab/sort-popover triggers.
- `ui/file_browser_actions.js`: UI action handlers (selection, address bar editing and `Tab`/`Shift+Tab` completion, drag/external drops including sidebar pin/reorder, sort field/column/direction and view persistence, inline tree expand/collapse, and search toggles).
- `ui/file_browser_controller.js`: Workspace controller coordinating `fsAdapter`, navigation rollback, split/tab/ratio lifecycle, vault resets, host `context.state` provider registration, legacy session fallback, and `trimMemory()` cache trimming.
- `ui/file_browser_shortcuts.js`: Folio and Norton Commander keyboard shortcut bindings (2D Grid arrows, viewport-scaled `PageUp`/`PageDown`, List tree `Shift+ArrowRight`/`Shift+ArrowLeft`, `Ctrl+R`, `Ctrl+Alt+N`, `Ctrl+Shift+Enter`, `Ctrl+Tab`/`Ctrl+Shift+Tab`, multi-path `Ctrl+Shift+C`), incremental type-ahead dispatch, and active-viewport/modal/control guards.
- `ui/file_browser_interactions.js`: Delegated pane listeners, marquee rectangle loop, and cross-pane/sidebar/pin-reorder/Trash drop target hit-testing.
- `ui/file_browser_shell_events.js`: Reactive Core and App Shell event subscriptions, `core:config:changed` scope filtering, vault-transition tracking (`resolveVaultTransition`), `viewport:split-ratio-changed`, and `session-state:changed` synchronization.
- `ui/file_browser_shell_surfaces.js`: App Shell 7-surface mount/cleanup helpers, Status bar item count and selected file byte totals, and chrome and pane render dispatchers.
- `ui/stratomicon-files.js`: App Shell `activate(context)` entrypoint returning `{ dispose, trimMemory }`, exported `trimPluginMemory()`, `visibilitychange` deferred cache trimming, `context.ui` contract check, `context.state` provider wiring, lifecycle wiring, and idempotent `dispose()` teardown.
- `ui/stratomicon-files.css`: Scoped `.sf-*` Folio-aligned styles using Stratomicon CSS custom properties only (shared `.skit-*` overlay/drag styles come from Stratomicon's `stratomicon-ui.css`).

## 4. Tooling, Type Contracts, and Tests

- `jsconfig.json`, `types/stratomicon-plugin.d.ts`: Static JSDoc/TS ambient contracts (mirroring Stratomicon `frontend/types/*.d.ts`: per-vault `PluginStateApi`, vertical split + `splitRatio`, pane-aware tabs, `onExternalFileDrop`, `STRAT-PLUGIN 0.3.0` `SystemFsHostApi`, and `StratomiconUiApi` for `context.ui`).
- `stratomicon-files.code-workspace`: Project editor settings, hygiene defaults, search/watcher exclusions, verification/packaging tasks, and Node test debug launch configurations (kept in sync by `scripts/check-rules.py`).
- `scripts/check-rules.py`: Automated hygiene, SPDX header, `AGENTS.md` budget, ES-module DAG cycle detection, forbidden sink, size advisory, and `stratomicon-files.code-workspace` parity checker.
- `scripts/pack-plugin.sh`: Deterministic `.nomp` archive builder under `dist/plugins/` with `STRAT-PLUGIN 0.3.0` bounds checks and SHA-256 reporting.
- `scripts/verify.sh`: Unified verification runner (`--fast` and full gates).
- `tests/helpers/stratomicon_ui.mjs`: Resolves and imports Stratomicon's `STRATOMICON_UI` from `STRATOMICON_UI_PATH` or sibling `../stratomicon/frontend/stratomicon-ui/index.js`.
- `tests/helpers/mock_dom.mjs`: Shared Mock DOM and mocked `ShellPluginContext` (vertical split + `splitRatio`, tabs, footers, right panel, `getVaultEpoch`, host `context.ui`, optional `context.state`, optional `systemFs`).
- `tests/file_browser_model.test.mjs`: Path security, breadcrumbs, `ext:` search, natural directional sorting, search/Recents display subpaths, highlight segmentation, selection byte summary, config normalization, formatters, and SVG placeholder tests.
- `tests/file_browser_navigation_helpers.test.mjs`: Incremental type-ahead jump, desktop/vault address-bar `Tab` completion, pinned-folder drag reordering, mode path compatibility, and session restore planning tests.
- `tests/file_browser_virtualizer.test.mjs`: Windowed virtualization (>200 rows) geometry, responsive 2D Grid column/delta math, viewport-scaled page stepping, container measurement, and virtualizer lifecycle teardown tests.
- `tests/file_browser_workspace_state.test.mjs`: Host `context.state` snapshot compaction (`< 64 KiB`), async directory reconciliation, split-ratio persistence, config-scope filtering, vault-transition tracking, and real Stratomicon `createShellHost` restart/reset/toggle/mode-transition round-trip tests.
- `tests/fs_adapter.test.mjs`: Vault v1 fallback projection and desktop `context.systemFs` adapter tests.
- `tests/file_browser_ops_and_menus.test.mjs`: Unit tests for context menus, conflict-aware transfers, file mutations, and Undo/Redo invariants.
- `tests/file_browser_views.test.mjs`: Unit tests for Details Inspector, Left sidebar/footer/Settings chrome, and List/Grid/Columns pane rendering.
- `tests/file_browser_lifecycle_hardening.test.mjs`: Lifecycle rollback, vault switch/close isolation, async watch/epoch races, shortcut/blur guards, marquee selection, and drop-target geometry tests.
- `tests/shell_lifecycle.test.mjs`: Full 7-surface lifecycle, vertical split, Norton Commander `F6` move, cross-pane drag-and-drop, session restore, modals/popovers, Trash/Open With, XSS, `trimPluginMemory()`, and `dispose()` tests.
- `tests/package_parity.test.mjs`: `plugin.nom`, `rulesets/config.nom`, deterministic `.nomp` ZIP, unpacked SHA-256 parity, and `stratomicon-files.code-workspace` tooling drift tests.

## 5. Vertical-Slice Change Checklists

### Adding a Persisted Plugin Option

1. Declare the option field in `rulesets/config.nom` (`stratomicon-files_config`).
2. Add option constant and normalization in `ui/file_browser_model.js`, setter in `ui/file_browser_actions.js`, and Settings UI control in `ui/file_browser_chrome_view.js`.
3. Add tests in `tests/file_browser_model.test.mjs` and `tests/shell_lifecycle.test.mjs`, update `docs/specs/plugin-contract.md`, and run `./scripts/verify.sh`.

### Adding a New Host System-FS Capability

1. Document the method, DTO, and permission in `docs/specs/stratomicon-host-api-extensions.md` and `types/stratomicon-plugin.d.ts`.
2. Wire the System-FS call in `ui/fs_adapter.js` and capability-gated fallback in `ui/fs_adapter_vault.js`.
3. Expose the action in `ui/file_browser_ops.js`, `ui/file_browser_actions.js`, and `ui/file_browser_menus.js`, add tests in `tests/fs_adapter.test.mjs` and `tests/shell_lifecycle.test.mjs`, and run `./scripts/verify.sh`.
