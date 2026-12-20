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
- `rulesets/config.nom`: `STRAT-RULESET 0.5.0` schema for `stratomicon-files_config` (`sort_by`, `folders_first`, `view_mode`, `show_hidden`, `start_split`, `pinned_paths`, `hidden_places`).
- `ui/`: Pure vanilla ES-module frontend and scoped stylesheet served directly from directory or `.nomp` package.

## 3. Explorer Domain, Adapters, and App Shell Views (`ui/`)

Shared UI kit modules (`components.js`, `dom_helpers.js`, `theme_helpers.js`, `split_workspace.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`, `stratomicon-ui.css`) live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected via frozen 8-namespace `context.ui` (`STRAT-UIKIT 0.1.0-draft`).

- `ui/file_browser_paths.js`: Vault and Windows/Linux system path security validators, `UiWorkspaceLocation` path extraction (`getLocationPath`), `extractBasename`, breadcrumbs, parent/join helpers, duplicate naming, control/BiDi stripping.
- `ui/file_browser_ui_helpers.js`: Shared UI micro-helpers (`WeakMap`-cached `getExplorerStyleScope`, `EMPTY_STRING_SET`, `getFirstElementChild`, `isPointInPositiveRect`, `resolveEventElement`).
- `ui/file_browser_model.js`: Explorer location/tab-state/history-focus helpers (`createExplorerLocation`, `createExplorerTabState`, `cloneExplorerTabState`, `getExplorerTabState`, `getTabFocusPath`, `setTabFocusPath`), search query parser (`ext:...`), five-mode sorter (`name`, `kind`, `newest`, `oldest`, `size` + `foldersFirst`), config normalizer, file categories, formatters.
- `ui/file_icons.js`: Safe-DOM monochrome UI icons and Folio-style SVG preview placeholders (folder silhouettes and extension-badged file cards).
- `ui/fs_adapter_vault_ops.js`: Vault v1 single-entry copy/move/delete mutations, conflict-policy enforcement (`fail`, `skip`, `rename`, `overwrite`), single-pass sibling child indexing, and UTF-8 text decoding guards.
- `ui/fs_adapter_vault.js`: Stratomicon Vault v1 directory projection fallback adapter.
- `ui/fs_adapter_system_codec.js`: Desktop System-FS payload normalization, path validation, archive target resolution, and batch-outcome classification helpers.
- `ui/fs_adapter.js`: Dual-mode adapter selector and desktop `context.systemFs` adapter.
- `ui/file_browser_menus.js`: Context menu builders (folder, file, empty pane, Trash, sidebar place, tab) and Keyboard Shortcuts catalog.
- `ui/file_browser_inspector_view.js`: Shared Details + SVG Placeholder Inspector renderer (`columns` mode, `right_panel`, `Space` preview).
- `ui/file_browser_pane_content.js`: Indexed List/Expandable-Tree, Grid, and Columns content renderers, `O(delta)` selection DOM sync, `O(1)` cursor scroll targeting, and `O(1)` scroll-container resolution.
- `ui/file_browser_pane_view.js`: Per-pane pathbar, inline search strip, Trash and truncation banners, and top-level pane renderer.
- `ui/file_browser_chrome_view.js`: Left panel (`HOME` + `VIEWS`), Left footer (`?`, view cycle, Sort popover), Right panel host, Settings card.
- `ui/file_browser_state.js`: Monomorphic explorer and pane runtime state factories, `O(1)` visible-row indexing (`indexVisibleRows`, `findVisibleEntry`, `getVisibleRowIds`, single-selection `getSelectedEntries`), tab navigation snapshots/rollback, and focus-path resolution.
- `ui/file_browser_transfer.js`: Batch transfer partitioning, sequential Replace / Skip / Keep both conflict coordinator (Trash-before-replace on desktop System-FS, permanent overwrite fallback, Vault parity), Undo filtering, and status formatting.
- `ui/file_browser_ops_helpers.js`: Bounded undo/redo stack controller, Quick Preview modal renderer, chunked external-drop statting, and file-operation validation/grouping helpers.
- `ui/file_browser_ops.js`: File creation, rename, move/copy transfer, paste, duplicate, Trash, permanent delete, compress, and opposite-pane transfer commands.
- `ui/file_browser_loader.js`: Directory, bounded-concurrency expanded subtree, debounced search, inspector Open With apps, and OS watch loader.
- `ui/file_browser_menu_actions.js`: Context-menu command handler table and entry/empty-pane/sidebar-place/tab context-menu triggers.
- `ui/file_browser_actions.js`: UI action handlers (selection, address bar, drag/external drops, sort/view persistence, inline tree and search toggles).
- `ui/file_browser_controller.js`: Workspace controller coordinating `fsAdapter`, navigation rollback, split/tab lifecycle, vault resets, and config persistence.
- `ui/file_browser_shortcuts.js`: Folio and Norton Commander keyboard shortcut bindings with active-viewport, modal/menu suspension, and native-control target guards.
- `ui/file_browser_interactions.js`: Delegated pane listeners, marquee rectangle loop, and cross-pane/sidebar/Trash drop target hit-testing.
- `ui/file_browser_shell_surfaces.js`: App Shell 7-surface mount/cleanup helpers, chrome and pane render dispatchers, and reactive Core/Shell event subscriptions.
- `ui/stratomicon-files.js`: App Shell `activate(context)` entrypoint, `context.ui` contract check, lifecycle wiring, and idempotent `dispose()` teardown.
- `ui/stratomicon-files.css`: Scoped `.sf-*` Folio-aligned styles using Stratomicon CSS custom properties only (shared `.skit-*` overlay/drag styles come from Stratomicon's `stratomicon-ui.css`).

## 4. Tooling, Type Contracts, and Tests

- `jsconfig.json`, `types/stratomicon-plugin.d.ts`: Static JSDoc/TS ambient contracts (including vertical split, pane-aware tabs, `onExternalFileDrop`, `STRAT-PLUGIN 0.3.0` `SystemFsHostApi`, and `StratomiconUiApi` for `context.ui`).
- `stratomicon-files.code-workspace`: Project editor settings, hygiene defaults, search/watcher exclusions, verification/packaging tasks, and Node test debug launch configurations (kept in sync by `scripts/check-rules.py`).
- `scripts/check-rules.py`: Automated hygiene, SPDX header, `AGENTS.md` budget, ES-module DAG cycle detection, forbidden sink, size advisory, and `stratomicon-files.code-workspace` parity checker.
- `scripts/pack-plugin.sh`: Deterministic `.nomp` archive builder under `dist/plugins/` with `STRAT-PLUGIN 0.3.0` bounds checks and SHA-256 reporting.
- `scripts/verify.sh`: Unified verification runner (`--fast` and full gates).
- `tests/helpers/stratomicon_ui.mjs`: Resolves and imports Stratomicon's `STRATOMICON_UI` from `STRATOMICON_UI_PATH` or sibling `../stratomicon/frontend/stratomicon-ui/index.js`.
- `tests/helpers/mock_dom.mjs`: Shared Mock DOM and mocked `ShellPluginContext` (vertical split, tabs, footers, right panel, host `context.ui`, optional `systemFs`).
- `tests/file_browser_model.test.mjs`: Path security, breadcrumbs, `ext:` search, sorting, config normalization, formatters, and SVG placeholder tests.
- `tests/fs_adapter.test.mjs`: Vault v1 fallback projection and desktop `context.systemFs` adapter tests.
- `tests/file_browser_ops_and_menus.test.mjs`: Unit tests for context menus, conflict-aware transfers, file mutations, and Undo/Redo invariants.
- `tests/file_browser_views.test.mjs`: Unit tests for Details Inspector, Left sidebar/footer/Settings chrome, and List/Grid/Columns pane rendering.
- `tests/file_browser_lifecycle_hardening.test.mjs`: Lifecycle rollback, vault switch/close isolation, async watch/epoch races, shortcut/blur guards, marquee selection, and drop-target geometry tests.
- `tests/shell_lifecycle.test.mjs`: Full 7-surface lifecycle, vertical split, Norton Commander `F6` move, cross-pane drag-and-drop, modals/popovers, Trash/Open With, XSS, and `dispose()` tests.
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
