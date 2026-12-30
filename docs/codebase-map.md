# Stratomicon Files Codebase Map

Quick-orientation index for documentation, runtime package files, domain-organized explorer modules, scripts, and tests. Keep synchronized when adding or moving modules.

## 1. Documentation (`docs/`)

- `docs/architecture.md`: Desktop architecture, domain folder structure, per-slot entrypoints and dynamic `import()` code splitting, host-provided 7-namespace `context.ui` (`stratomicon-ui`), `STRAT-PLUGIN 0.5.0` Tile App Shell + external `IframeSandbox` flow, DAG, packaging parity, and open boundaries.
- `docs/codebase-map.md`: This file.
- `docs/decisions/0001-desktop-explorer-and-host-boundaries.md`: ADR recording confirmed decisions (desktop System-FS spec + Vault fallback, WASM removal, standalone UI kit incubation, dual Inspector + SVG placeholders).
- `docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md`: ADR recording adoption of `STRAT-PLUGIN 0.3.0`, desktop host permissions (`system_fs:*`, `os:launch`), `High (Host access)` risk policy, and Linux MIME lookup fix.
- `docs/decisions/0003-host-provided-stratomicon-ui.md`: ADR recording migration of `ui/kit/` into Stratomicon (`frontend/stratomicon-ui/` + deeply frozen `context.ui`) and removal of `ui/kit/` from `stratomicon-files`.
- `docs/decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md`: ADR recording adoption of `STRAT-PLUGIN 0.4.0` Tile App Shell (`window` + `settings`), external `IframeSandbox` (`plugin-bridge/1`) lazy isolation, floating context menu, `stratomicon-files::config`, `Ctrl+[`/`Ctrl+]`, and `shell.openVaultFile`.
- `docs/decisions/0005-multi-window-and-cross-window-transfer.md`: ADR recording migration to `window_mode multi`, removal of internal tabs and vertical split, `STRAT-PLUGIN-024` cross-window drag and drop (including `app-docs` interop), Desktop System-FS <-> Vault bridge (`ui/adapters/fs_adapter_vault_bridge.js`), and `version: 2` multi-window `context.state`.
- `docs/decisions/0006-local-path-link-handler.md`: ADR recording `link_handler` (`local_path`) registration in `plugin.nom`, strict `file:///` and local path validation, reveal-only file navigation, Vault mode in-vault fallback, and `"shell:open-link"` / `launchParams` coordination.
- `docs/decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md`: ADR recording the clean cut to `STRAT-PLUGIN 0.5.0`, per-slot entrypoints (`ui/entries/`), `shell.mountWindowSlot`, `windowShell.registerStateProvider`, host-routed commands/actions, `context.config.watch`, host clipboard cut-state, `context.thumbnails.createPool`, `strat-plugin` CLI, Dev SDK types/test host, and documented exclusions (`createConfigForm`, `createVirtualGrid`, reusable CI workflow).
- `docs/specs/plugin-contract.md`: Normative `0.21.0` contract for `plugin.nom`, `rulesets/config.nom`, path security, Tile App Shell window/drawer/settings integration, and UI behavior.
- `docs/specs/stratomicon-host-api-extensions.md`: Reference specification for Stratomicon Core / Tauri Host (`context.systemFs`, `system_fs:*`, `os:launch`, `clipboard:read`/`clipboard:write`, `settings:read`/`settings:write`) and Tile App Shell (`windowShell` 19 methods including `registerStateProvider`, `shell.mountWindowSlot`, `context.settings`, `context.thumbnails.createPool`, `STRAT-PLUGIN-024` transfer drag/drop, `STRAT-PLUGIN-025` unified Shell clipboard + `getCutState`/`onCutStateChange`, `IframeSandbox` `plugin-bridge/1`, 7-namespace `context.ui`) consumed in `STRAT-PLUGIN 0.5.0`.
- `docs/guides/development.md`: Testing, `.nomp` packaging (`strat-plugin`), dev-mode loading, local Stratomicon installation, and manual verification walkthrough.

## 2. Runtime Package Root

- `plugin.nom`: `NOM Base 1.0.0` / `STRAT-PLUGIN 0.5.0` external plugin manifest (`id stratomicon-files`, `name "Files"`, `version 0.21.0`, `origin external`, zero WASM, 2 UI slots with per-slot `entry`: `files-browser` `window` (`window_mode multi`) + `files-settings` `settings`, `link_handler lh-local-path` targeting `local_path`, `config_section` with `storage_bucket device`, clipboard + settings + Vault + desktop System-FS permissions).
- `rulesets/config.nom`: `STRAT-RULESET 0.5.0` schema (independent schema `0.1.0`) for `stratomicon-files::config` (`sort_by`, `sort_direction`, `folders_first`, `view_mode`, `show_hidden`, `restore_session`, `session_path`, `pinned_paths`, `hidden_places`).
- `ui/`: Pure vanilla ES-module frontend organized into `ui/entries/`, `ui/domain/`, `ui/adapters/`, `ui/ops/`, `ui/views/`, `ui/shell/`, plus root `ui/stratomicon-files.js` and `ui/stratomicon-files.css` (73 runtime files total).

## 3. Explorer Modules (`ui/`)

Shared UI kit modules (`components.js`, `dom_helpers.js`, `theme_helpers.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`, `stratomicon-ui.css`) live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected via frozen 7-namespace `context.ui` (`STRAT-UIKIT`).

### Entrypoints & Styles (`ui/`, `ui/entries/`)

- `ui/entries/files_window_entry.js`: Dedicated per-slot `files-browser` `STRAT-PLUGIN 0.5.0` entrypoint statically mounting `ui/shell/file_browser_window_runtime.js` via `shell.mountWindowSlot` without loading Settings modules.
- `ui/entries/files_settings_entry.js`: Dedicated per-slot `files-settings` `STRAT-PLUGIN 0.5.0` entrypoint statically mounting `ui/shell/file_browser_settings_surface.js` via `shell.registerSettingsSection` without loading explorer runtime modules.
- `ui/stratomicon-files.js`: Minimal dynamic-import combined fallback `ui.entry` (`2`-file static closure) validating 7-namespace `context.ui` and lazily importing `ui/shell/file_browser_window_runtime.js` via `shell.mountWindowSlot` or `ui/shell/file_browser_settings_surface.js` via `shell.registerSettingsSection`.
- `ui/stratomicon-files.css`: Scoped `.sf-*` Folio-aligned styles using Stratomicon Tier 2 CSS custom properties only.

### Pure Domain, Policies, State, and Geometry (`ui/domain/`)

- `ui/domain/file_browser_constants.js`: Shared plugin/slot/drawer/option IDs, `PLUGIN_EVENT_TOPICS` (`FS_MUTATED`), `buildPluginEventTopic`, `emitPluginEvent`, `requireStratomiconUi`, `FORBIDDEN_KEYS`, `CONFLICT_ERROR_CODES`, `SORT_MENU_OPTIONS`, `createDefaultVaultCapabilities`, `resolveClipboardCapabilities`, `supportsFolderCopy`, `isRelevantConfigChange`, `hasHostWorkspaceStateApi`, `hasWindowStateProvider`, and `readOwnValue`.
- `ui/domain/file_browser_path_security.js`: Layer-0 path and Unicode security validators (`isSafeSingleSegment`, `isSafeVaultRelativePath`, `isSafeSystemPath`, `isStrictAbsoluteSystemPath`, `normalizeFileUriToLocalPath`, `normalizeLocalPathLinkTarget`, `stripTrailingSystemSeparators`), UTF-8 encoder/decoder bounds, Windows device-name guards, and control/BiDi stripping.
- `ui/domain/file_browser_paths.js`: Vault-to-system / system-to-vault mapping helpers, `UiWorkspaceLocation` path extraction (`getLocationPath`), `extractBasename`, breadcrumbs, parent/join helpers, and duplicate naming.
- `ui/domain/file_browser_sort.js`: File-category classification, natural five-mode directional sorting (`name`, `kind`, `newest`, `oldest`, `size`, `asc`/`desc`, `foldersFirst`), `ext:` search parsing and root-relative filtering, search/Recents display subpaths, and zero-regex `<mark>` highlight segmentation.
- `ui/domain/file_browser_config.js`: Prototype-safe plugin settings normalization (`normalizeConfigOptions`, `normalizeViewMode`, `VALID_VIEW_MODES`) and epoch-guarded device-bucket host `context.settings` read/write (`loadNormalizedConfigOptions`, `persistConfigOption`).
- `ui/domain/file_browser_formatters.js`: Timestamp, file-kind, byte-size, folder-count, and error formatters, `computeSelectionByteSummary`, `boundOpenSiblingPaths`, and `buildOpenFileOptions`.
- `ui/domain/file_browser_model.js`: Explorer location descriptors (`createExplorerLocation`), view-state constructors/cloners (`createExplorerViewState`, `cloneExplorerViewState`, `getExplorerViewState`), and `resolveWindowShellHeaderMeta`.
- `ui/domain/file_browser_workspace.js`: Single-window navigation history, per-entry focus state (`getFocusPath`/`setFocusPath`, `getHistoryState`/`setHistoryState`), and versioned JSON codec with legacy v1 split-workspace migration.
- `ui/domain/file_browser_navigation_helpers.js`: Incremental type-ahead filename jump controller, address-bar `Tab`/`Shift+Tab` directory completion, pinned-folder drag reordering, mode-scoped path compatibility checks, `local_path` link candidate resolution, and single-path session restore planning.
- `ui/domain/file_browser_state.js`: Monomorphic single-window explorer and pane runtime state factories, `O(1)` visible-row indexing, narrow single-owner mutators (`bumpEntryMenuEpoch`, `markDirtyWhileInactive`, `setActiveVaultIdentity`, `setPendingFocusPath`), navigation rollback snapshots, cache trimming, and File-handling routing predicates.
- `ui/domain/file_browser_menu_policy.js`: Pure `STRAT-PLUGIN-023` single-object `ShellActionContext` builders (`vault-file`/`vault-folder` within the `128`-char path limit and `stratomicon-files:*` contexts).
- `ui/domain/file_browser_shortcuts_catalog.js`: Deeply frozen Folio-aligned keyboard shortcuts reference catalog rendered in the `?` modal.
- `ui/domain/file_browser_thumbnail_policy.js`: Pure thumbnail and Tier B preview eligibility matrix, target/URL security validators, cache-bust normalization, deterministic cache keys, and diagnostic error formatting.
- `ui/domain/file_browser_transfer_codec.js`: Shared transfer (`STRAT-PLUGIN-024`) and clipboard (`STRAT-PLUGIN-025`) entry codecs, dual System-FS/Vault projection, clipboard spec builders, incoming candidate validation, and bounded chunked `statPath` hydration.
- `ui/domain/file_browser_transfer_hit_test.js`: Pure DOM hit-testing, drop-target validation, capability gating, and edge-scroll helpers for incoming `STRAT-PLUGIN-024` cross-window transfers.
- `ui/domain/file_browser_transfer_summary.js`: Pure batch transfer partitioning, Undo move record extraction, outcome classification, entry stub construction, and status formatting.
- `ui/domain/file_browser_ui_helpers.js`: Shared UI micro-helpers (`WeakMap`-cached `getExplorerStyleScope`, `EMPTY_STRING_SET`, `getFirstElementChild`, `isPointInPositiveRect`, `resolveEventElement`).
- `ui/domain/file_browser_virtualizer.js`: Windowed virtualization (>200 rows) geometry, responsive 2D Grid column/delta math, viewport-scaled `PageUp`/`PageDown` stepping, and reusable `setTotalCount` virtualizer controller.

### Host-Mediated Filesystem Adapters (`ui/adapters/`)

- `ui/adapters/fs_adapter_capabilities.js`: Lightweight desktop System-FS and Vault capability probes (`buildSystemCapabilities`, `buildVaultCapabilities`, `probeExplorerCapabilities`) shared by adapters and standalone Settings.
- `ui/adapters/fs_adapter_outcome_helpers.js`: Shared batch-outcome classification, coded error construction, and canonical transfer error-code normalization.
- `ui/adapters/fs_adapter_vault_projection.js`: Pure Vault directory projection, file normalization, sibling bounding, and recents LRU cache helpers.
- `ui/adapters/fs_adapter_vault_ops.js`: Vault v1 single-entry copy/move/delete mutations, recursive folder copy, conflict-policy enforcement, and UTF-8 text decoding guards.
- `ui/adapters/fs_adapter_vault.js`: Stratomicon Vault fallback adapter with `shell.openVaultFile`, explicit Vault `openExternally`, `plugin-bridge/1` watch support, and gated `canReveal`.
- `ui/adapters/fs_adapter_system_codec.js`: Desktop System-FS payload normalization, path validation, archive target resolution, and batch-outcome helpers.
- `ui/adapters/fs_adapter_vault_bridge.js`: Desktop System-FS <-> Vault integrity bridge routing in-vault and vault-to-external transfers through `context.files`.
- `ui/adapters/fs_adapter.js`: Dual-mode adapter selector and desktop `context.systemFs` adapter.

### Asynchronous Operations, Loader, Clipboard, and Thumbnails (`ui/ops/`)

- `ui/ops/file_browser_jobs.js`: Active file-operation tracker, delayed indeterminate progress reveal (`180` ms), unique per-step host `jobId` allocation, cooperative cancellation, and `isJobCancelledError`.
- `ui/ops/file_browser_transfer.js`: Interactive Replace / Skip / Keep both conflict coordinator and batch transfer executor.
- `ui/ops/file_browser_batch_rename_plan.js`: Pure batch rename spec defaults, target name transforms (`Pattern`, `Prefix / suffix`, literal `Find & replace`), entry validation, and collision diagnostics.
- `ui/ops/file_browser_batch_rename.js`: Deepest-parent-first + chain/cycle-temp-hop step scheduler, rollback-safe executor on `adapter.renameEntry`, and atomic Undo/Redo builder (dynamically imported on demand).
- `ui/ops/file_browser_ops_helpers.js`: Bounded undo/redo stack controller, Quick Preview modal renderer, chunked external-drop statting, and file-operation validation helpers.
- `ui/ops/file_browser_ops_mutations.js`: Entry create, single/batch rename (dynamically importing batch rename + modal), compress (dynamically importing compress dialog), Trash, permanent delete, and Empty Trash flows.
- `ui/ops/file_browser_ops.js`: `createFileOperations` coordinator for transfer execution, entry open/preview, external OS drop import, and multi-path copy.
- `ui/ops/file_browser_clipboard.js`: Unified `STRAT-PLUGIN-025` Shell clipboard controller (`context.shell.clipboard`, `windowShell.registerClipboardTarget`), sole owner of `state.clipboard`, host-tracked `cutKeys` / `getCutState()` / `onCutStateChange()` `.sf-item-cut` dimming, and legacy local fallback.
- `ui/ops/file_browser_links.js`: Host `link_handler` (`local_path`) target resolution, reveal-only file navigation, spawn-echo deduplication, and pre-init coalescing.
- `ui/ops/file_browser_session.js`: Sidebar place/pin mutations, directory verification, host-dirty signaling, and legacy plugin-settings (`session_path`) session restore fallback.
- `ui/ops/file_browser_loader.js`: Directory, bounded-concurrency expanded subtree, debounced search, inspector Open With apps, Tier B preview, and OS watch loader.
- `ui/ops/file_browser_preview_cache.js`: Tier B `context.previews.inspect` payload sanitization, singleflight deduplication, and epoch-guarded LRU cache (`64` previews).
- `ui/ops/file_browser_thumbnails.js`: Central thumbnail (`context.thumbnails.createPool`) and Tier B preview (`context.previews`) coordinator delegating concurrency (`max 4`), priority scheduling, singleflight dedup, ref-counted LRU revocation, and `memory:trim` to the host pool while keeping plugin-side URL/path guards, error caching, and DOM view bindings.

### Safe-DOM Views, Icons, Menus, and Modals (`ui/views/`)

- `ui/views/file_icons.js`: Safe-DOM monochrome UI icons and Folio-style SVG preview placeholders.
- `ui/views/file_browser_settings_view.js`: Standalone Settings -> Plugin options -> Files card safe-DOM builder and synchronizer.
- `ui/views/file_browser_chrome_view.js`: Grouped Left drawer (`HOME`, `PINNED`, `DEVICES`, `VIEWS`), sticky Left footer (`?`, view toggle, Sort popover), and Right drawer host.
- `ui/views/file_browser_inspector_preview.js`: Tier B preview metadata-chip/excerpt/list safe-DOM renderers and stage thumbnail binding helpers.
- `ui/views/file_browser_inspector_view.js`: Shared Details, Central Thumbnail, and Tier B Preview Inspector renderer.
- `ui/views/file_browser_pane_items.js`: Pure safe-DOM List/Grid item, sticky sort column header, entry state flag/badge, empty-state, and lazy thumbnail slot builders.
- `ui/views/file_browser_pane_virtual_slice.js`: Incremental `O(delta)` virtual window slice patcher, reusable spacer management, and thumbnail slot detachment helpers.
- `ui/views/file_browser_pane_content.js`: Indexed List/Expandable-Tree and Grid content renderers reusing active virtualizers and `PaneThumbnailScope` (`IntersectionObserver`) across same-`viewMode` refreshes, plus `O(delta)` selection sync and `O(1)` cursor targeting.
- `ui/views/file_browser_pane_view.js`: Memoized breadcrumb/address bar, inline search strip, Trash and truncation banners, and top-level pane renderer.
- `ui/views/file_browser_menus.js`: Context menu item builders (with canonical icons, radial `shortLabel`, and `actionId`).
- `ui/views/file_browser_context_menu.js`: Safe-DOM fallback in-iframe floating context menu dynamically imported only on legacy hosts or `transport_unavailable` fallback.
- `ui/views/file_browser_batch_rename_modal.js`: Safe-DOM batch rename modal dynamically imported on demand.
- `ui/views/file_browser_compress_dialog.js`: Safe-DOM Compress selection modal (`.zip`/`.tar.gz`) dynamically imported on demand.
- `ui/views/file_browser_thumbnail_bindings.js`: DOM thumbnail view bindings for Inspector / Quick Preview stages and shared `IntersectionObserver` pane scopes.

### Tile App Shell Runtime, Actions, and Coordination (`ui/shell/`)

- `ui/shell/file_browser_menu_dispatch.js`: Tier 4 host overlay (`shell.openContextMenu`) context-menu dispatch, trigger capture, dismissal, and local fallback routing.
- `ui/shell/file_browser_menu_actions.js`: Context-menu command handler table and entry/empty-pane/sidebar-place/sort-popover openers.
- `ui/shell/file_browser_actions.js`: UI action routing (selection, address bar editing and `Tab` completion, drag/external drops, sort and viewMode persistence, tree expansion, search toggles).
- `ui/shell/file_browser_navigation.js`: Navigation-with-rollback, `launchParams` location application, and multi-window `shell.spawnWindow` helpers.
- `ui/shell/file_browser_controller.js`: Single-window explorer controller coordinating adapter, navigation, fileOps, clipboard, vault resets, session restore, and memory trimming.
- `ui/shell/file_browser_commands.js`: Host-routed Command Palette (`shell.registerCommand`) and `STRAT-PLUGIN-023` contextual Action Registry (`shell.registerAction` `open-in-files`) registrations (`routing: "focused_window" | "spawn_or_focus"`).
- `ui/shell/file_browser_shortcuts.js`: Folio keyboard shortcut bindings (with `createShortcutManager` built-in `guardOverlays`/`ignoreWhenHidden`), incremental type-ahead dispatch, and native-control guards.
- `ui/shell/file_browser_interactions.js`: Delegated pane listeners, marquee selection, and local sidebar pin-reorder drop target hit-testing.
- `ui/shell/file_browser_transfer_drag.js`: Host-brokered `STRAT-PLUGIN-024` cross-window drag and drop controller (`windowShell.startDrag` / `windowShell.registerDropTarget`).
- `ui/shell/file_browser_workspace_state.js`: Per-window `windowShell.registerStateProvider` (`STRAT-PLUGIN 0.5.0`) `version: 2` capture, `< 64 KiB` compaction, async directory reconciliation, legacy v2 multi-window migration, and close-undo snapshots.
- `ui/shell/file_browser_shell_events.js`: Reactive `shell.watchVault`, supplemental Core topics, `context.settings.watch` (with diffed refresh and deferred in-flight write flush), clipboard, link, and sibling `fs-mutated` event subscriptions plus vault-transition tracking.
- `ui/shell/file_browser_settings_surface.js`: Isolated standalone Settings card controller (`9`-file static closure) probing capabilities and watching device-scoped settings via `context.settings` / `context.settings.watch` with `createDisposableScope` teardown without importing explorer runtime modules or touching window state.
- `ui/shell/file_browser_shell_surfaces.js`: Multi-window Tile Window mount, Left/Right drawer registration, header sync (host-deduplicated), clipboard/drop/close-state hooks.
- `ui/shell/file_browser_window_runtime.js`: Per-window explorer runtime bootstrapper statically mounted by `ui/entries/files_window_entry.js` (and dynamically imported by fallback `ui/stratomicon-files.js`), with `createDisposableScope` teardown, `observeTileVisibility` + `visibilitychange` memory trimming, and lazy dynamic-import fallback context menu.

## 4. Tooling, Type Contracts, and Tests

- `jsconfig.json`, `types/stratomicon-plugin-sdk.d.ts`, `types/stratomicon-files-local.d.ts`: Static JSDoc/TS ambient contracts synced from Stratomicon's Plugin Dev SDK (`STRAT-PLUGIN 0.5.0` Tile App Shell, 19-method `WindowShellApi`, `ShellClipboardApi`, `PluginFilesApi`, `PluginSettingsApi`, `PluginSecretsApi`, `PluginThumbnailsApi.createPool`, `PluginPreviewsApi`, `SystemFsHostApi`, and 7-namespace `StratomiconUiApi`) plus plugin-local ambient typedefs.
- `stratomicon-files.code-workspace`: Project editor settings, hygiene defaults, search/watcher exclusions, verification/packaging/version-bump tasks, and Node test debug launch configurations.
- `scripts/bump-versions.py`, `scripts/check-rules.py`, `scripts/impact-scope.py`, `scripts/node-test-reporter.mjs`, `scripts/pack-plugin.sh`, `scripts/verify.sh`, `scripts/wt.sh`, `scripts/wt-title.py`: Version bumping, automated hygiene/DAG/CSS/CI/SDK-parity/audit-diff rules, change-impact test scoping, compact failure-only test reporter, deterministic `.nomp` packager (`strat-plugin pack` + Python fallback), parallel cross-OS verification runner, and isolated `wt/<slug>` worktree manager with fail-closed `ready-list` queue classification and `WT`/`WTC`/`--origin-only` conversation title sync.
- `tests/helpers/stratomicon_ui.mjs`, `tests/helpers/mock_dom.mjs`: Real host `STRATOMICON_UI` and official Dev SDK test host (`createPluginTestHost`, `loadPluginDescriptorFromDir`) resolver and shared Mock DOM / mocked `0.5.0` Tile App Shell harness.
- `tests/scripts/shell_helpers.py`, `tests/scripts/test_bump_versions.py`, `tests/scripts/test_check_rules.py`, `tests/scripts/test_impact_scope.py`, `tests/scripts/test_verify.py`, `tests/scripts/test_wt.py`: Python `unittest` regression suites for repo tooling.
- `tests/architecture_optimization.test.mjs`: Regression tests enforcing per-slot entry isolation closures (`files_window_entry.js` / `files_settings_entry.js`), fallback dynamic `import()` code-splitting closures, synchronous slot-mount `activate()` hydration, virtualizer + `IntersectionObserver` reuse across same-mode refreshes, centralized event helpers, lightweight capability probing, and state mutators.
- `tests/file_browser_actions_and_interactions.test.mjs`: Menu actions, explorer actions, keyboard shortcuts, `Shift+F10`/ContextMenu anchoring, pin-reorder/marquee interactions, and incremental virtual slice diffing tests.
- `tests/file_browser_batch_rename.test.mjs`: Batch multi-file rename planner, cycle/chain scheduler, rollback, Undo/Redo, and modal DOM tests.
- `tests/file_browser_clipboard.test.mjs`: `STRAT-PLUGIN-025` clipboard payload builders, dual offers, OS file-list/app-docs resolution, sibling cut dimming, and permission-denied fail-closed tests.
- `tests/file_browser_compress_dialog.test.mjs`: Compress dialog format selector (`.zip` / `.tar.gz`), UTF-8 defaults, extension syncing, validation, and teardown tests.
- `tests/file_browser_context_menu.test.mjs`: Fallback floating context menu, cascading submenus, keyboard navigation, dismissal, and viewport clamping tests.
- `tests/file_browser_hardening_coordination.test.mjs`: Multi-window close isolation, STRAT-CONFIG pin projection, vault reset/launchParams/navigation rollback races, shell event reload, `local_path` link handler E2E/coalescing/hardening, `Shift+F10` lifecycle, and vault-switch job cancellation tests.
- `tests/file_browser_jobs.test.mjs`: Delayed progress reveal, unique per-step `jobId`, idempotent cancellation, lifecycle abort cleanup, and `isJobCancelledError` tests.
- `tests/file_browser_lifecycle_hardening.test.mjs`: Activation/mount rollback, vault closed/opened races, hidden-window deferral, shortcut/marquee/drop-target guards, type-ahead, address bar Tab completion, pinning/reorder, legacy session restore, and `trimPluginMemory`/`visibilitychange` tests.
- `tests/file_browser_menus.test.mjs`: Shortcuts catalog, empty-pane/entry/sidebar context menu builders, `STRAT-PLUGIN-023` `Open with >` cap/context builders, and `resolveVaultActionNavigationTarget` tests.
- `tests/file_browser_model.test.mjs`: Path security, vault/system mapping, breadcrumbs, `ext:` search, natural directional sorting, highlight segmentation, selection byte summary, config normalization, formatters, and SVG placeholder tests.
- `tests/file_browser_navigation_helpers.test.mjs`: Incremental type-ahead jump, desktop/vault address-bar `Tab` completion, pinned-folder drag reordering, mode path compatibility, and single-path session restore planning tests.
- `tests/file_browser_ops.test.mjs`: File creation, rename, batch rename delegation, Trash, permanent delete, compress, copyPath, external drop, Undo/Redo, epoch guards, state timers/trimming, and `createPaneLoader` tests.
- `tests/file_browser_thumbnails.test.mjs`: Central thumbnail and Tier B preview service (eligibility, URL security, bounded concurrency, priority queue, singleflight dedup, ref-counted LRU revocation, error Retry, `IntersectionObserver` scope, `trimMemory`/`restoreTrimmed`).
- `tests/file_browser_transfer.test.mjs`: Batch transfer partitioning, Undo move extraction, status formatting, and interactive Replace / Skip / Keep both conflict/cancellation tests.
- `tests/file_browser_transfer_drag.test.mjs`: `STRAT-PLUGIN-024` drag specs, dual in-vault offers, hover hit-testing, self/parent guards, `app-docs` drop parsing, and highlight cleanup tests.
- `tests/file_browser_views.test.mjs`: Details Inspector, Left sidebar/footer/Settings card, List/Grid pane rendering, breadcrumbs, search highlights, entry state indicators, virtualization, and thumbnail/Tier B preview view tests.
- `tests/file_browser_virtualizer.test.mjs`: Windowed virtualization geometry, responsive 2D Grid column/delta math, viewport-scaled page stepping, container measurement, and virtualizer lifecycle teardown tests.
- `tests/file_browser_workspace.test.mjs`: Single-window navigation history, focus state, and `version: 2` serialization/hydration codec tests.
- `tests/file_browser_workspace_state.test.mjs`: Per-window `windowShell.registerStateProvider` `version: 2` capture/compaction, async directory reconciliation, legacy v2 migration, `settings.watch` deferred flush, `observeTileVisibility`, `shell.watchVault`, vault transitions, Settings isolation, host-routed command/action registration, and header RPC rollback tests.
- `tests/fs_adapter.test.mjs`: Vault v1 fallback projection, external `plugin-bridge/1` async RPCs, desktop `context.systemFs` adapter, File handling routing, and `fs_adapter_vault_bridge.js` tests.
- `tests/package_parity.test.mjs`: `plugin.nom`, `rulesets/config.nom`, deterministic `.nomp` ZIP/SHA-256 parity across domain subdirectories, workspace tooling drift, and linked-worktree `stratomicon-ui` resolution tests.
- `tests/shell_iframe_sandbox.test.mjs`: End-to-end real Stratomicon Tile Shell `createShellHost` + `IframeSandbox` + official Dev SDK `createPluginTestHost` / `loadPluginDescriptorFromDir` (`plugin-bridge/1`) per-slot entrypoint, per-window state persistence, host-routed commands, DnD (`Files <-> Files` and `app-docs`), Settings auto-height, unified clipboard, `local_path` link routing, and `STRAT-PLUGIN-023` host `openContextMenu` tests.
- `tests/shell_lifecycle.test.mjs`: Core activation, multi-window Tile Window + Left/Right drawer + Settings lifecycle, cross-window Move/Copy DnD, System-FS Open With/Trash/external drop, Vault reactive events, double-click open, conflict dialogs, and `context.ui` validation tests.
- `tests/shell_lifecycle_features.test.mjs`: 2D Grid/List tree/header sorting, keyboard shortcuts, Open containing folder, virtualized 320-item pane, File handling, `windowShell` titles, unified Shell clipboard, central thumbnails/Tier B previews, batch rename modal, host `openContextMenu`, `registerAction`, progress bar/cancellation, sibling forwarding, and Compress modal tests.

## 5. Vertical-Slice Change Checklists

### Adding a Persisted Plugin Option

1. Declare the option field in `rulesets/config.nom` (`stratomicon-files::config`).
2. Add the option constant in `ui/domain/file_browser_constants.js`, normalization in `ui/domain/file_browser_config.js`, setter in `ui/shell/file_browser_actions.js`, and Settings UI control in `ui/views/file_browser_settings_view.js` + `ui/shell/file_browser_settings_surface.js`.
3. Add tests in `tests/file_browser_model.test.mjs` and `tests/file_browser_lifecycle_hardening.test.mjs`, update `docs/specs/plugin-contract.md`, and run `./scripts/verify.sh`.

### Adding a New Host System-FS Capability

1. Document the method, DTO, and permission in `docs/specs/stratomicon-host-api-extensions.md` and sync `types/stratomicon-plugin-sdk.d.ts` from Stratomicon's SDK.
2. Wire capability detection in `ui/adapters/fs_adapter_capabilities.js`, System-FS call in `ui/adapters/fs_adapter.js`, and capability-gated fallback in `ui/adapters/fs_adapter_vault.js`.
3. Expose the action in `ui/ops/file_browser_ops.js` (or `ui/ops/file_browser_ops_mutations.js`), `ui/shell/file_browser_actions.js`, and `ui/views/file_browser_menus.js`, add tests in `tests/fs_adapter.test.mjs` and `tests/shell_lifecycle.test.mjs`, and run `./scripts/verify.sh`.
