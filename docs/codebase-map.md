# Stratomicon Files Codebase Map

Index of docs, `ui/` modules, scripts, tests, and vertical-slice checklists.

## 1. Documentation (`docs/`)

- `docs/architecture.md`: Scope, data/UI flow diagram, layers, DAG/purity checks, packaging bounds.
- `docs/codebase-map.md`: This index and vertical-slice checklists.
- `docs/specs/plugin-contract.md`: Normative `0.22.0` contract (manifest, config, paths, Tile Shell).
- `docs/specs/stratomicon-host-api-extensions.md`: Host APIs (`systemFs`, `windowShell`, `settings`, `023`–`025`).
- `docs/guides/development.md`: Prerequisites, verification CLI flags, packaging, dev mode, manual QA.
- `docs/decisions/0001`..`0007`: ADRs (`0001` no-WASM, `0002` 0.3.0, `0003` host `ui`, `0004` 0.4.0,
  `0005` multi-window/`024`, `0006` `local_path`, `0007` 0.5.0/`context.settings`/SDK).

## 2. Runtime Package Root

- `plugin.nom`: `STRAT-PLUGIN 0.5.0` (`id stratomicon-files`, `version 0.22.0`, `origin external`, zero WASM,
  per-slot entries, `lh-local-path`, `storage_bucket device`).
- `rulesets/config.nom`: `STRAT-RULESET 0.5.0` schema (`0.1.0`, `stratomicon-files::config`, reject unknowns).
- `ui/`: Vanilla ES modules + `.sf-*` CSS (SSOT list: `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs`).

## 3. Explorer Modules (`ui/`)

Host injects 7-namespace `context.ui`. Test column names suites in `tests/<name>.test.mjs`.

### Root & Entries (`ui/`, `ui/entries/`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `entries/files_window_entry.js` | `files-browser` slot entry (`mountWindowSlot`). | `architecture_optimization` |
| `entries/files_settings_entry.js` | Isolated `files-settings` slot entry. | `architecture_optimization` |
| `stratomicon-files.js` | Dynamic-import fallback `ui.entry`. | `shell_lifecycle` |
| `stratomicon-files.css` | Scoped `.sf-*` styles (Tier 2 tokens, motion). | `package_parity` |

### Pure Domain (`ui/domain/`: 100% DOM-Free, Enforced by `check-rules.py`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `file_browser_config.js` | Config norm & `context.settings` I/O. | `file_browser_model` |
| `file_browser_constants.js` | IDs, `FS_MUTATED`, UI/state predicates. | `file_browser_model` |
| `file_browser_formatters.js` | Formatters, byte totals, open siblings. | `file_browser_model` |
| `file_browser_menu_policy.js` | `023` `ShellActionContext` (`<= 128` ch). | `file_browser_menus` |
| `file_browser_model.js` | Locations, view state, header metadata. | `file_browser_model` |
| `file_browser_navigation_helpers.js` | Type-ahead, `Tab`, pin/link/restore math. | `file_browser_navigation_helpers` |
| `file_browser_path_security.js` | Path, `file:///`, UTF-8, BiDi guards. | `file_browser_model` |
| `file_browser_paths.js` | Vault/system map, breadcrumbs, join. | `file_browser_model` |
| `file_browser_shortcuts_catalog.js` | Frozen Folio shortcuts catalog. | `file_browser_menus` |
| `file_browser_sort.js` | Categories, 5-mode sort, `ext:` search. | `file_browser_model` |
| `file_browser_state.js` | Runtime state, `O(1)` index, mutators. | `file_browser_ops` |
| `file_browser_thumbnail_policy.js` | Thumb/preview eligibility & URL guards. | `file_browser_thumbnails` |
| `file_browser_transfer_codec.js` | `024`/`025` codecs, dual offers, stat. | `file_browser_clipboard` |
| `file_browser_transfer_summary.js` | Partition, Undo moves, status text. | `file_browser_transfer` |
| `file_browser_ui_helpers.js` | `WeakMap` style scope, rect, accessors. | `file_browser_views` |
| `file_browser_virtualizer.js` | Virtualizer (>200), 2D Grid/page math. | `file_browser_virtualizer` |
| `file_browser_workspace.js` | History, focus paths, `v2` JSON codec. | `file_browser_workspace` |

### Host-Mediated Filesystem Adapters (`ui/adapters/`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `fs_adapter_capabilities.js` | Lightweight probes & `resolvePlaceIconName`. | `fs_adapter` |
| `fs_adapter_outcome_helpers.js` | Batch outcomes, coded/normalized errors. | `fs_adapter` |
| `fs_adapter_system_codec.js` | System-FS codec (decoupled from Vault). | `fs_adapter` |
| `fs_adapter_vault_projection.js` | Vault dir projection, recents LRU. | `fs_adapter` |
| `fs_adapter_vault_ops.js` | Vault ops, `copyFolder`, conflicts, UTF-8. | `fs_adapter` |
| `fs_adapter_vault.js` | Vault adapter (`openVaultFile`, watch). | `fs_adapter` |
| `fs_adapter_vault_bridge.js` | System-FS <-> Vault `context.files` bridge. | `fs_adapter` |
| `fs_adapter.js` | Dual-mode selector & `systemFs` adapter. | `fs_adapter` |

### Asynchronous Operations & Loaders (`ui/ops/`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `file_browser_batch_rename_plan.js` | Batch rename rules & collision checks. | `file_browser_batch_rename` |
| `file_browser_batch_rename.js` | Cycle-safe executor, rollback, Undo (lazy). | `file_browser_batch_rename` |
| `file_browser_clipboard.js` | `025` clipboard (`cutKeys`/`onCutStateChange`). | `file_browser_clipboard` |
| `file_browser_inspector_loader.js` | Places cache, Open With & Tier B loader. | `file_browser_ops` |
| `file_browser_jobs.js` | Job tracker, `180` ms reveal, `jobId`. | `file_browser_jobs` |
| `file_browser_links.js` | `local_path` resolver, echo dedup, coalesce. | `file_browser_hardening_coordination` |
| `file_browser_loader.js` | Directory, tree, search, watch loader. | `file_browser_ops` |
| `file_browser_ops_helpers.js` | Undo/redo stack, drop statting, copy path. | `file_browser_ops` |
| `file_browser_ops_mutations.js` | Create, rename, compress (lazy), Trash. | `file_browser_ops` |
| `file_browser_ops.js` | Ops coordinator (transfers, open, preview). | `file_browser_ops` |
| `file_browser_preview_cache.js` | Tier B sanitize, singleflight, `64` LRU. | `file_browser_thumbnails` |
| `file_browser_session.js` | Pins, dir checks, `session_path` fallback. | `file_browser_lifecycle_hardening` |
| `file_browser_thumbnails.js` | `createPool` thumbs & Tier B coordinator. | `file_browser_thumbnails` |
| `file_browser_transfer.js` | Conflict prompt & batch transfer runner. | `file_browser_transfer` |

### Safe-DOM Views & Modals (`ui/views/`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `file_icons.js` | Monochrome UI icons & SVG placeholders. | `file_browser_model` |
| `file_browser_batch_rename_modal.js` | Batch rename modal (lazy `import()`). | `file_browser_batch_rename` |
| `file_browser_chrome_view.js` | Left drawer (`HOME`/`PINNED`/`DEVICES`/`VIEWS`). | `file_browser_views` |
| `file_browser_compress_dialog.js` | Compress modal (`.zip`/`.tar.gz`, lazy). | `file_browser_compress_dialog` |
| `file_browser_context_menu.js` | Lazy fallback in-iframe context menu. | `file_browser_context_menu` |
| `file_browser_inspector_preview.js` | Tier B chips, `<pre>` excerpts, thumbs. | `file_browser_views` |
| `file_browser_inspector_view.js` | Details Inspector + `Opens with` select. | `file_browser_views` |
| `file_browser_menus.js` | Menu builders (icons, 8-app `Open with >`). | `file_browser_menus` |
| `file_browser_pane_content.js` | List/Grid renderers, virtualizer reuse. | `file_browser_views` |
| `file_browser_pane_items.js` | List/Grid items, sort headers, badges. | `file_browser_views` |
| `file_browser_pane_view.js` | Breadcrumbs/address bar, search, banners. | `file_browser_views` |
| `file_browser_pane_virtual_slice.js` | Incremental `O(delta)` slice patcher. | `file_browser_actions_and_interactions` |
| `file_browser_preview_modal.js` | `Space` Quick Preview + live Open With. | `file_browser_ops` |
| `file_browser_settings_view.js` | Standalone Settings -> Files card view. | `file_browser_views` |
| `file_browser_thumbnail_bindings.js` | Stage bindings & `IntersectionObserver`. | `file_browser_thumbnails` |

### Tile App Shell Runtime & Coordination (`ui/shell/`)

| Module | Responsibility | Test |
| :--- | :--- | :--- |
| `file_browser_actions.js` | Actions (select, `Tab`, drops, sort/view). | `file_browser_actions_and_interactions` |
| `file_browser_commands.js` | Host-routed commands & `open-in-files`. | `file_browser_workspace_state` |
| `file_browser_controller.js` | Window controller (nav, ops, trim). | `shell_lifecycle` |
| `file_browser_interactions.js` | Pane listeners, marquee, pin-reorder drag. | `file_browser_actions_and_interactions` |
| `file_browser_menu_actions.js` | Menu handlers & popover openers. | `file_browser_actions_and_interactions` |
| `file_browser_menu_dispatch.js` | Tier 4 `openContextMenu` dispatch/fallback. | `file_browser_menus` |
| `file_browser_navigation.js` | Rollback nav, `launchParams`, `spawnWindow`. | `file_browser_hardening_coordination` |
| `file_browser_settings_surface.js` | Isolated Settings (`context.settings`). | `file_browser_workspace_state` |
| `file_browser_shell_events.js` | `watchVault`, `settings.watch`, `fs-mutated`. | `file_browser_workspace_state` |
| `file_browser_shell_surfaces.js` | Tile Window mount, drawers, header/hooks. | `shell_lifecycle` |
| `file_browser_shortcuts.js` | Folio shortcuts (`guardOverlays`), jump. | `file_browser_actions_and_interactions` |
| `file_browser_transfer_drag.js` | `024` cross-window DnD (`startDrag`/drop). | `file_browser_transfer_drag` |
| `file_browser_transfer_hit_test.js` | Unified O(1) `elementFromPoint` hit-tester. | `file_browser_transfer_drag` |
| `file_browser_window_runtime.js` | Window bootstrap, `observeTileVisibility`. | `shell_lifecycle` |
| `file_browser_workspace_state.js` | Per-window `registerStateProvider` `v2`. | `file_browser_workspace_state` |

## 4. Scripts, Types, and Integration Tests

### Support Scripts (`scripts/`)

| Script | Responsibility | Test (`tests/scripts/` or `tests/`) |
| :--- | :--- | :--- |
| `_common.sh` | Cross-OS Bash helpers (Python, `strat-plugin`, PIDs). | `test_verify.py` |
| `_common.py` | Python core (NOM, `VERSION_MIRRORS`, Git, writes). | `test_bump_versions.py` |
| `_run-script-tests.py` | Weighted parallel shard runner for script tests. | `test_verify.py` |
| `bump-versions.py` | Minor bump, `--check`, `--json` mirror check. | `test_bump_versions.py` |
| `check-rules.py` | Hygiene, DAG, domain purity, Settings, `--audit-diff`, `--json`. | `test_check_rules.py` |
| `impact-scope.py` | Scoped test selection & `--reverse-deps <path> [--json]`. | `test_impact_scope.py` |
| `node-test-reporter.mjs` | Compact failure-only `node --test` reporter. | `test_verify.py` |
| `pack-plugin.sh` | Deterministic `.nomp` pack (`strat-plugin pack`/fallback). | `package_parity.test.mjs` |
| `verify.sh` | Gate runner (`--fast`, `--changed`, `--paths`, `--push`, `--timing`). | `test_verify.py` |
| `wt.sh` | `wt/<slug>` worktrees (`list`, `ready-list`, `resolve-this`, `preflight-merge --require-review`, `--json`). | `test_wt.py` |
| `wt-title.py` | Title sync & `ready-queue --json` merge classifier. | `test_wt.py` |

### Integration Suites, Types & Helpers

Types: `jsconfig.json`, `types/stratomicon-plugin-sdk.d.ts`, `types/stratomicon-files-local.d.ts`,
`stratomicon-files.code-workspace`. Helpers: `tests/helpers/{stratomicon_ui,mock_dom}.mjs`, `shell_helpers.py`.

| Suite (`tests/`) | Coverage |
| :--- | :--- |
| `architecture_optimization.test.mjs` | Per-slot closures, lazy splits, virtualizer + `IntersectionObserver` reuse. |
| `package_parity.test.mjs` | `plugin.nom`, `config.nom`, `EXPECTED_RUNTIME_FILES`, `.nomp` SHA-256. |
| `shell_iframe_sandbox.test.mjs` | Real `createShellHost` + `IframeSandbox` + SDK `createPluginTestHost`. |
| `shell_lifecycle*.test.mjs` | Multi-window lifecycle, drawers, DnD, clipboard, thumbs, rename, menus. |
| `file_browser_*_hardening*.test.mjs` | Multi-window races, `local_path` coalescing, rollback, hidden trim. |

## 5. Vertical-Slice Change Checklists

### Adding a Persisted Config Option
1. Add field to `rulesets/config.nom` (`stratomicon-files::config`).
2. Wire constant (`file_browser_constants.js`), norm (`file_browser_config.js`), action (`file_browser_actions.js`),
   and Settings (`file_browser_settings_view.js`, `file_browser_settings_surface.js`).
3. Update `docs/specs/plugin-contract.md`, add tests, run `./scripts/verify.sh --changed`.

### Adding a System-FS Capability
1. Update `docs/specs/stratomicon-host-api-extensions.md` and `types/stratomicon-plugin-sdk.d.ts`.
2. Wire probe (`fs_adapter_capabilities.js`), desktop (`fs_adapter.js`), and fallback (`fs_adapter_vault.js`).
3. Expose via `ui/ops/`, `file_browser_actions.js`, `file_browser_menus.js`; test in `fs_adapter.test.mjs`.

### Adding a Menu or Command Palette Action
1. Add handler (`file_browser_actions.js`, `file_browser_menu_actions.js`) and menu/command (`file_browser_menus.js`,
   `file_browser_commands.js`).
2. Update `file_browser_shortcuts_catalog.js` and `file_browser_shortcuts.js` if bound (avoid host keys).
3. Test in `file_browser_menus`, `file_browser_actions_and_interactions`, `shell_lifecycle_features`.

### Adding or Splitting a `ui/` Module
1. Place in layer (`ui/domain/` DOM-free; `files_settings_entry.js` isolated) with 2-line SPDX header.
2. Update `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs` and this map.
3. Run `python3 -B scripts/check-rules.py` and `./scripts/verify.sh --changed`.

### Syncing Upstream SDK Types
1. Copy `../stratomicon/sdk/types/stratomicon-plugin-sdk.d.ts` to `types/stratomicon-plugin-sdk.d.ts` (keep local
   typedefs in `types/stratomicon-files-local.d.ts`).
2. Run `python3 -B scripts/check-rules.py` and `tsc --noEmit -p jsconfig.json`.
3. Sync changed APIs in `docs/specs/stratomicon-host-api-extensions.md` and run `./scripts/verify.sh --changed`.
