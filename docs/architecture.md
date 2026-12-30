# Stratomicon Files Architecture

This document describes the desktop architecture of `stratomicon-files` (`0.21.0`), its pure vanilla ES-module UI organized by architectural layer under `ui/` (`entries/`, `domain/`, `adapters/`, `ops/`, `views/`, `shell/`), its per-slot entrypoints and dynamic `import()` feature splitting for Stratomicon's external iframe sandbox, its host-provided 7-namespace `context.ui` (`stratomicon-ui`), its dual-mode filesystem adapter (`context.systemFs` with Vault v1 fallback), and its `STRAT-PLUGIN 0.5.0` Tile App Shell and `local_path` `link_handler` integration.

## 1. Purpose and Desktop Scope

`stratomicon-files` is an external (`origin external`) desktop multi-window file explorer plugin for Windows and Linux modeled on Folio and Omafile (`omarchy-omafile`):

- **Zero WASM, pure vanilla ES modules with per-slot entrypoints and dynamic `import()` splitting:** Ships as an inspectable `STRAT-PLUGIN 0.5.0` package (`RiskLevel::High`, `host_access` due to explicit desktop host permissions; zero WASM binary overhead, zero runtime npm dependencies, zero frontend build step; see [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) through [ADR 0007](decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md)). `plugin.nom` declares dedicated per-slot entrypoints (`ui/entries/files_window_entry.js` for `files-browser` and `ui/entries/files_settings_entry.js` for `files-settings`), while `ui/stratomicon-files.js` stays a thin combined fallback `ui.entry` (`2`-file static closure) lazily importing `ui/shell/file_browser_window_runtime.js` or `ui/shell/file_browser_settings_surface.js` (`9`-file static closure backed by `ui/adapters/fs_adapter_capabilities.js` and `ui/domain/file_browser_config.js`). Rarely-used or legacy features (`ui/views/file_browser_context_menu.js`, `ui/views/file_browser_compress_dialog.js`, `ui/ops/file_browser_batch_rename.js`, and `ui/views/file_browser_batch_rename_modal.js`) load dynamically on demand.
- **Multi-window Tile App Shell exploration, local link routing, cross-window transfer, and unified clipboard:** Mounts independent `window_mode multi`, `placement top` Tile Windows (`stratomicon-files:files-browser`) via manifest-driven `shell.mountWindowSlot` inside isolated `<iframe sandbox="allow-scripts">` instances (`plugin-bridge/1`). Declares `link_handler lh-local-path` (`targets local_path`, `window_slot files-browser`, `priority 100`) so local filesystem links from `.nom` documents open folders or reveal files in Files via `launchParams.kind === "local_path"` on fresh spawn and host-only `"shell:open-link"` on existing windows. Zero internal tabs or internal vertical split; users tile multiple Files windows side-by-side and move or copy files and folders across windows or between Files and Stratomicon's Vault Workspace (`app-docs`) via host-brokered `STRAT-PLUGIN-024` drag and drop (`ui/shell/file_browser_transfer_drag.js`) and `STRAT-PLUGIN-025` unified Shell clipboard (`ui/ops/file_browser_clipboard.js`, including native OS file-list paste and host-tracked `cutKeys` / `onCutStateChange` `.sf-item-cut` dimming). Each window manages its own directory, history, breadcrumb/address bar (`Ctrl+L` with `Tab`/`Shift+Tab` completion), inline search (`/` with `ext:...`, cancelable `jobId`, relative subpaths, and `<mark>` highlights), and per-window view mode via `ui/domain/file_browser_workspace.js`.
- **Folio surfaces, host-brokered context menus, and pooled central thumbnails/previews:** Registers a combined Left drawer (`HOME`, `PINNED` with drag-to-pin and drag-reorder, `DEVICES`, `VIEWS`: `Recents`, `Trash`, plus sticky `?` shortcuts / view-toggle / Sort footer) and a Right Details Inspector drawer (`Symlink target`, `Opens with` selector, Tier B preview metadata chips/excerpts/lists) via `windowShell.registerDrawerView`, renders List/Expandable-Tree (clickable `Name`, `Size`, `Modified` column headers + static `sm` row thumbnails), Grid (`md` thumbnails with `preserveAnimation`, `ANIM` badge, and diagnostic error badge), and `Space` Quick Preview (`xl` thumbnail + Tier B preview) with windowed virtualization (>200 entries) that reuses its virtualizer and `PaneThumbnailScope` (`IntersectionObserver`) across same-`viewMode` refreshes via `ui/views/file_browser_pane_content.js` and `ui/views/file_browser_pane_virtual_slice.js`, delegates thumbnail pooling (`maxConcurrent: 4`, priority queue, singleflight dedup, ref-counted LRU revocation, `memory:trim`) to `context.thumbnails.createPool`, delegates context menus to Stratomicon's Tier 4 host overlay (`shell.openContextMenu`, `STRAT-PLUGIN-023`) via `ui/shell/file_browser_menu_dispatch.js` with host auto-budgeting and an 8-app `Open with >` cap overflowing to `"More apps in Details..."` (lazily loading `ui/views/file_browser_context_menu.js` only on legacy hosts or `transport_unavailable` fallback), registers host-routed Command Palette commands and contextual `open-in-files` (`Open in Files`) via `shell.registerCommand` / `shell.registerAction` (`routing: "focused_window" | "spawn_or_focus"`), renders an in-window bottom status bar, persists per-window state via `windowShell.registerStateProvider` (`version: 2`, migrating legacy v1/v2 snapshots) + `onCaptureCloseState`/`restoredState`, persists and watches device-scoped plugin preferences via `context.settings` / `context.settings.watch` (`storage_bucket device`, `"This device"` scope badge in Settings), reclaims closed-window entry/place/undo state on dispose, and trims transient caches and thumbnail object URLs via `trimPluginMemory()` and `visibilitychange`.
- **Host-mediated dual-mode I/O and Vault bridge:** Auto-detects Stratomicon's desktop System-FS API (`context.systemFs`, [stratomicon-host-api-extensions.md](specs/stratomicon-host-api-extensions.md)) once `system_fs:read` is approved in Settings -> Plugins, bridges in-vault and vault-to-external Desktop System-FS transfers through `context.files` (`ui/adapters/fs_adapter_vault_bridge.js`) to keep Stratomicon's Vault index synchronized, and falls back cleanly to Stratomicon Vault mode (`ui/adapters/fs_adapter_vault.js` + `ui/adapters/fs_adapter_vault_ops.js` + `ui/adapters/fs_adapter_vault_projection.js`) before approval.

## 2. Host-Mediated Data and UI Flow

```mermaid
flowchart LR
    Shell["Stratomicon Tile App Shell (IframeSandbox / plugin-bridge/1)"] -->|"files-browser slot"| WinEntry["ui/entries/files_window_entry.js"]
    Shell -->|"files-settings slot"| SetEntry["ui/entries/files_settings_entry.js"]
    Shell -.->|"combined fallback ui.entry"| Entry["ui/stratomicon-files.js"]
    WinEntry --> WinRt["ui/shell/file_browser_window_runtime.js"]
    SetEntry --> SettingsSurf["ui/shell/file_browser_settings_surface.js"]
    Entry -.->|"dynamic import"| WinRt
    Entry -.->|"dynamic import"| SettingsSurf
    SettingsSurf --> SettingsView["ui/views/file_browser_settings_view.js"]
    SettingsSurf --> Caps["ui/adapters/fs_adapter_capabilities.js"]
    SettingsSurf --> Config["ui/domain/file_browser_config.js"]
    WinRt --> Events["ui/shell/file_browser_shell_events.js"]
    WinRt --> Surfaces["ui/shell/file_browser_shell_surfaces.js"]
    WinRt --> Ctrl["ui/shell/file_browser_controller.js"]
    WinRt --> Inter["ui/shell/file_browser_interactions.js"]
    WinRt --> Shortcuts["ui/shell/file_browser_shortcuts.js"]
    WinRt --> TransferDrag["ui/shell/file_browser_transfer_drag.js"]
    WinRt -.->|"dynamic import (legacy fallback)"| CtxMenu["ui/views/file_browser_context_menu.js"]
    Surfaces --> Commands["ui/shell/file_browser_commands.js"]
    Surfaces --> Pane["ui/views/file_browser_pane_view.js"]
    Surfaces --> Chrome["ui/views/file_browser_chrome_view.js"]
    Surfaces --> Insp["ui/views/file_browser_inspector_view.js"]
    Insp --> InspPrev["ui/views/file_browser_inspector_preview.js"]
    Ctrl --> Nav["ui/shell/file_browser_navigation.js"]
    Ctrl --> Actions["ui/shell/file_browser_actions.js"]
    Ctrl --> Clip["ui/ops/file_browser_clipboard.js"]
    Ctrl --> Links["ui/ops/file_browser_links.js"]
    Ctrl --> Loader["ui/ops/file_browser_loader.js"]
    Ctrl --> Ops["ui/ops/file_browser_ops.js"]
    Ctrl --> Session["ui/ops/file_browser_session.js"]
    Ctrl --> State["ui/domain/file_browser_state.js"]
    Ctrl --> WorkspaceState["ui/shell/file_browser_workspace_state.js"]
    Ctrl --> Adapter["ui/adapters/fs_adapter.js"]
    Ops --> OpsMut["ui/ops/file_browser_ops_mutations.js"]
    OpsMut -.->|"dynamic import"| BatchRen["ui/ops/file_browser_batch_rename.js + views/file_browser_batch_rename_modal.js"]
    OpsMut -.->|"dynamic import"| CompDlg["ui/views/file_browser_compress_dialog.js"]
    Actions --> MenuAct["ui/shell/file_browser_menu_actions.js"]
    MenuAct --> MenuDisp["ui/shell/file_browser_menu_dispatch.js"]
    MenuAct --> Menus["ui/views/file_browser_menus.js"]
    Menus --> MenuPol["ui/domain/file_browser_menu_policy.js"]
    Adapter --> Caps
    Adapter --> SysFs["ui/adapters/fs_adapter_system_codec.js -> context.systemFs"]
    Adapter --> VaultBridge["ui/adapters/fs_adapter_vault_bridge.js -> context.files"]
    Adapter --> VaultFs["ui/adapters/fs_adapter_vault.js + vault_ops + vault_projection"]
    Pane --> PaneContent["ui/views/file_browser_pane_content.js"]
    PaneContent --> PaneItems["ui/views/file_browser_pane_items.js"]
    PaneContent --> Slice["ui/views/file_browser_pane_virtual_slice.js"]
    PaneContent --> Virt["ui/domain/file_browser_virtualizer.js"]
    PaneContent --> Thumbs["ui/ops/file_browser_thumbnails.js"]
    Thumbs --> ThumbBind["ui/views/file_browser_thumbnail_bindings.js"]
    Thumbs --> ThumbPol["ui/domain/file_browser_thumbnail_policy.js"]
    Thumbs --> PrevCache["ui/ops/file_browser_preview_cache.js"]
```

### Host-Provided `stratomicon-ui` (`context.ui`, `STRAT-UIKIT`)

Reusable, plugin-agnostic UI kit modules live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected into both direct and iframe-sandboxed plugins as deeply frozen 7-namespace `context.ui` (`version: "1.0.0"`) alongside host-loaded `stratomicon-ui.css` (`.skit-*` classes):

- `context.ui.components`: Composable safe-DOM `STRAT-UI` component builders extended via `.sf-*` classes.
- `context.ui.dom`: Safe DOM element builders, class composition (`composeClasses`), child mounting, SVG namespace icon factory (`stroke-width: 1.8`, canonical icon sizes), `<kbd>` badges, editable-target check, bounding-rect utilities, `createDisposableScope`, and `observeTileVisibility`.
- `context.ui.theme`: `STRAT-UI` Tier 2 token map (`UI_TOKENS`), z-index ceiling constants (`UI_Z_INDEX`), live token snapshot readers, and validated plugin style scoping (`createStyleScope("sf")`).
- `context.ui.selection`: Multi-select state machine (`Click`, `Shift` range, `Ctrl` toggle, `Ctrl+Arrow` cursor move, `Ctrl+A`, ordered `getSelectedIds`, marquee rectangle hit-testing).
- `context.ui.pointerDrag`: Pointer-capture drag-and-drop controller with multi-item ghost, opt-in `enableCopyMode: true` Move vs `Ctrl`-Copy toggle, `sourceZone` tracking, edge auto-scroll, Escape cancel, and click suppression.
- `context.ui.overlays`: Safe-DOM Dialog, Prompt, Confirm, multi-choice conflict dialog (`choose` resolving `{ actionId, applyToAll }`), Anchored Popover, and Keyboard Shortcuts modal service.
- `context.ui.shortcuts`: Active-window and modal/menu guarded keyboard shortcut matcher and section catalog builder.

### Explorer Layer Organization (`ui/`)

- `ui/entries/files_window_entry.js`, `ui/entries/files_settings_entry.js`, `ui/stratomicon-files.js`, and `ui/stratomicon-files.css`: Dedicated per-slot `files-browser` and `files-settings` `STRAT-PLUGIN 0.5.0` entrypoints, minimal dynamic-import fallback `ui.entry` (`activate(context)` and `trimPluginMemory()`), and plugin-scoped `.sf-*` stylesheet at the canonical `plugin.nom` paths.
- `ui/domain/`: Layer-0/5 pure domain primitives with zero pass-through barrels: shared constants, event topics/safe emitter, and host capability predicates (`file_browser_constants.js`), path/Unicode security (`file_browser_path_security.js`), path helpers (`file_browser_paths.js`), settings normalization and device-bucket `context.settings` I/O (`file_browser_config.js`), formatters (`file_browser_formatters.js`), location/view-state/header metadata (`file_browser_model.js`), natural directional sort and `ext:` search (`file_browser_sort.js`), single-window navigation history and focus state (`file_browser_workspace.js`), navigation/completion helpers (`file_browser_navigation_helpers.js`), monomorphic runtime state and narrow mutators (`file_browser_state.js`), `STRAT-PLUGIN-023` menu policy (`file_browser_menu_policy.js`), frozen shortcuts catalog (`file_browser_shortcuts_catalog.js`), thumbnail eligibility/cache policy (`file_browser_thumbnail_policy.js`), transfer/clipboard codecs, hit-testing, and pure transfer summaries (`file_browser_transfer_codec.js`, `file_browser_transfer_hit_test.js`, `file_browser_transfer_summary.js`), UI micro-helpers (`file_browser_ui_helpers.js`), and windowed virtualization (`file_browser_virtualizer.js`).
- `ui/adapters/`: Host-mediated filesystem adapters: lightweight capability probing (`fs_adapter_capabilities.js`), outcome classification (`fs_adapter_outcome_helpers.js`), System-FS codec (`fs_adapter_system_codec.js`), Vault projection and mutations (`fs_adapter_vault_projection.js`, `fs_adapter_vault_ops.js`, `fs_adapter_vault.js`), System-FS <-> Vault integrity bridge (`fs_adapter_vault_bridge.js`), and dual-mode selector (`fs_adapter.js`).
- `ui/ops/`: Asynchronous explorer workflows: cancelable job tracker (`file_browser_jobs.js`), conflict-aware batch transfers (`file_browser_transfer.js`), batch rename planner and step scheduler/executor (`file_browser_batch_rename_plan.js`, `file_browser_batch_rename.js`), file mutations and helpers (`file_browser_ops_helpers.js`, `file_browser_ops_mutations.js`, `file_browser_ops.js`), unified `STRAT-PLUGIN-025` clipboard (`file_browser_clipboard.js`), `local_path` link resolver (`file_browser_links.js`), sidebar/session persistence (`file_browser_session.js`), directory/tree/search/watch loader (`file_browser_loader.js`), and central thumbnail + Tier B preview coordinator (`file_browser_preview_cache.js`, `file_browser_thumbnails.js`).
- `ui/views/`: Safe-DOM view builders and renderers: monochrome icons and SVG placeholders (`file_icons.js`), Settings card (`file_browser_settings_view.js`), Left sidebar/footer and Right inspector host (`file_browser_chrome_view.js`), Details Inspector and Tier B preview (`file_browser_inspector_preview.js`, `file_browser_inspector_view.js`), List/Grid items, incremental virtual slice patcher, reusable virtualizer content host, and pathbar pane (`file_browser_pane_items.js`, `file_browser_pane_virtual_slice.js`, `file_browser_pane_content.js`, `file_browser_pane_view.js`), context menu builders and lazy fallback menu (`file_browser_menus.js`, `file_browser_context_menu.js`), on-demand modals (`file_browser_batch_rename_modal.js`, `file_browser_compress_dialog.js`), and thumbnail DOM bindings (`file_browser_thumbnail_bindings.js`).
- `ui/shell/`: Tile App Shell runtime coordination: host context-menu dispatch (`file_browser_menu_dispatch.js`), menu actions (`file_browser_menu_actions.js`), UI actions (`file_browser_actions.js`), navigation-with-rollback and window spawn (`file_browser_navigation.js`), single-window controller (`file_browser_controller.js`), host-routed Command Palette and `STRAT-PLUGIN-023` Action Registry (`file_browser_commands.js`), keyboard shortcuts (`file_browser_shortcuts.js`), DOM interactions (`file_browser_interactions.js`), `STRAT-PLUGIN-024` cross-window transfer drag (`file_browser_transfer_drag.js`), per-window `windowShell.registerStateProvider` `version: 2` persistence (`file_browser_workspace_state.js`), reactive `shell.watchVault`/`context.settings.watch`/sibling events (`file_browser_shell_events.js`), standalone Settings surface (`file_browser_settings_surface.js`), Tile Window/drawer surface mounting (`file_browser_shell_surfaces.js`), and browser window bootstrapper with `observeTileVisibility` (`file_browser_window_runtime.js`).

## 3. Unidirectional Module DAG

Zero circular ES-module imports exist across `ui/` (enforced automatically by `scripts/check-rules.py` over comment-stripped static and dynamic imports):

- Layer 0: `ui/domain/file_browser_constants`, `ui/domain/file_browser_path_security`, `ui/domain/file_browser_shortcuts_catalog`, `ui/domain/file_browser_ui_helpers`, `ui/domain/file_browser_virtualizer`, `ui/views/file_browser_thumbnail_bindings`.
- Layer 1: `ui/adapters/fs_adapter_capabilities`, `ui/adapters/fs_adapter_outcome_helpers`, `ui/domain/file_browser_paths`, `ui/domain/file_browser_workspace`, `ui/views/file_browser_compress_dialog`, `ui/views/file_browser_settings_view`.
- Layer 2: `ui/adapters/fs_adapter_vault_ops`, `ui/domain/file_browser_menu_policy`, `ui/domain/file_browser_navigation_helpers`, `ui/domain/file_browser_sort`, `ui/domain/file_browser_transfer_summary`, `ui/ops/file_browser_batch_rename_plan`, `ui/ops/file_browser_jobs`, `ui/shell/file_browser_commands`.
- Layer 3: `ui/domain/file_browser_config`, `ui/domain/file_browser_formatters`, `ui/domain/file_browser_thumbnail_policy`, `ui/domain/file_browser_transfer_codec`, `ui/ops/file_browser_batch_rename`, `ui/ops/file_browser_transfer`, `ui/shell/file_browser_menu_dispatch`, `ui/views/file_browser_menus`, `ui/views/file_icons`.
- Layer 4: `ui/adapters/fs_adapter_vault_projection`, `ui/domain/file_browser_model`, `ui/domain/file_browser_transfer_hit_test`, `ui/ops/file_browser_clipboard`, `ui/ops/file_browser_preview_cache`, `ui/shell/file_browser_settings_surface`, `ui/views/file_browser_batch_rename_modal`, `ui/views/file_browser_chrome_view`, `ui/views/file_browser_context_menu`, `ui/views/file_browser_inspector_preview`, `ui/views/file_browser_pane_items`.
- Layer 5: `ui/adapters/fs_adapter_vault`, `ui/domain/file_browser_state`, `ui/ops/file_browser_links`, `ui/ops/file_browser_session`, `ui/ops/file_browser_thumbnails`, `ui/shell/file_browser_transfer_drag`, `ui/views/file_browser_inspector_view`, `ui/views/file_browser_pane_virtual_slice`.
- Layer 6: `ui/adapters/fs_adapter_system_codec`, `ui/ops/file_browser_ops_helpers`, `ui/shell/file_browser_menu_actions`, `ui/shell/file_browser_navigation`, `ui/shell/file_browser_workspace_state`, `ui/views/file_browser_pane_content`.
- Layer 7: `ui/adapters/fs_adapter_vault_bridge`, `ui/ops/file_browser_loader`, `ui/ops/file_browser_ops_mutations`, `ui/shell/file_browser_actions`, `ui/shell/file_browser_interactions`, `ui/shell/file_browser_shell_events`, `ui/shell/file_browser_shortcuts`, `ui/views/file_browser_pane_view`.
- Layer 8: `ui/adapters/fs_adapter`, `ui/ops/file_browser_ops`, `ui/shell/file_browser_shell_surfaces`.
- Layer 9: `ui/shell/file_browser_controller`.
- Layer 10: `ui/shell/file_browser_window_runtime`.
- Layer 11: `ui/entries/files_settings_entry`, `ui/entries/files_window_entry`, `ui/stratomicon-files`.

## 4. Packaging Parity

Runtime files sit at repository root (`plugin.nom`, `rulesets/config.nom`, `ui/*` including `ui/entries/`, `ui/domain/`, `ui/adapters/`, `ui/ops/`, `ui/views/`, `ui/shell/`, 73 files total; `ui/kit/` is never bundled). `./scripts/pack-plugin.sh` prefers `strat-plugin pack` (with deterministic Python fallback) to build `dist/plugins/stratomicon-files-0.21.0.nomp`, excluding `docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`, hidden dot-entries, and `*.nomp`. Unpacked directory, `strat-plugin pack`, and Python fallback `.nomp` archives produce identical `stratomicon-plugin-sha256-v1` digests.

## 5. Open Design Boundaries

None. All previously deferred design boundaries are recorded and resolved in [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) through [ADR 0007](decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md).
