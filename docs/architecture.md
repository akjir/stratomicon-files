# Stratomicon Files Architecture

This document describes the desktop architecture of `stratomicon-files` (`0.17.0`), its pure vanilla ES-module UI consuming Stratomicon's host-provided 7-namespace `context.ui` (`stratomicon-ui`), its dual-mode filesystem adapter (`context.systemFs` with Vault v1 fallback), and its `STRAT-PLUGIN 0.4.0` Tile App Shell, `local_path` `link_handler`, and isolated external iframe sandbox integration.

## 1. Purpose and Desktop Scope

`stratomicon-files` is an external (`origin external`) desktop multi-window file explorer plugin for Windows and Linux modeled on Folio and Omafile (`omarchy-omafile`):

- **Zero WASM, pure vanilla ES modules:** Ships as an inspectable `STRAT-PLUGIN 0.4.0` package (`RiskLevel::High`, `host_access` due to explicit desktop host permissions; zero WASM binary overhead, zero runtime npm dependencies, zero frontend build step; see [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md), [ADR 0002](decisions/0002-adopt-strat-plugin-030-and-system-fs.md), [ADR 0003](decisions/0003-host-provided-stratomicon-ui.md), [ADR 0004](decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md), [ADR 0005](decisions/0005-multi-window-and-cross-window-transfer.md), and [ADR 0006](decisions/0006-local-path-link-handler.md)).
- **Multi-window Tile App Shell exploration, local link routing, cross-window transfer, and unified clipboard:** Mounts independent `window_mode multi`, `placement top` Tile Windows (`stratomicon-files:files-browser`) inside isolated `<iframe sandbox="allow-scripts">` instances (`plugin-bridge/1`). Declares `link_handler lh-local-path` (`targets local_path`, `window_slot files-browser`, `priority 100`) so local filesystem links from `.nom` documents open folders or reveal files in Files via `launchParams.kind === "local_path"` on fresh spawn and host-only `"shell:open-link"` on existing windows. Zero internal tabs or internal vertical split; users tile multiple Files windows side-by-side (via toolbar **New window**, folder context-menu **Open in new window**, or Command Palette **New Files window**) and move or copy files and folders across windows or between Files and Stratomicon's Vault Workspace (`app-docs`) via host-brokered `STRAT-PLUGIN-024` drag and drop (`ui/file_browser_transfer_drag.js`) and `STRAT-PLUGIN-025` unified Shell clipboard (`ui/file_browser_clipboard.js`, including native OS file-list paste and sibling-window `.sf-item-cut` dimming). Each window manages its own directory, history, breadcrumb/address bar (`Ctrl+L` with `Tab`/`Shift+Tab` completion), inline search (`/` with `ext:...`, cancelable `jobId`, relative subpaths, and `<mark>` highlights), and per-window view mode via `ui/file_browser_workspace.js`.
- **Lazy per-surface iframe isolation:** `activate(context)` registers only `files-browser` (`window`) and `files-settings` (`settings`). Opening Settings mounts a standalone config card (`ui/file_browser_settings_surface.js` + `ui/file_browser_settings_view.js`) that communicates over `context.config` and `${pluginId}:config-updated` without booting the explorer runtime or registering `context.state`, preventing sibling-iframe state races.
- **Folio surfaces, host-brokered context menus, and central thumbnails/previews:** Registers a combined Left drawer (`HOME`, `PINNED` with drag-to-pin and drag-reorder, `DEVICES`, `VIEWS`: `Recents`, `Trash`, plus sticky `?` shortcuts / view-toggle / Sort footer) and a Right Details Inspector drawer (`Symlink target`, `Opens with` selector, Tier B preview metadata chips/excerpts/lists) via `windowShell.registerDrawerView`, renders List/Expandable-Tree (clickable `Name`, `Size`, `Modified` column headers + static `sm` row thumbnails), Grid (`md` thumbnails with `preserveAnimation`, `ANIM` badge, and diagnostic error badge), and `Space` Quick Preview (`xl` thumbnail + Tier B preview) with windowed virtualization (>200 entries) and safe-DOM SVG fallbacks via `ui/file_browser_thumbnails.js` (`context.thumbnails` and `context.previews`), delegates context menus to Stratomicon's Tier 4 host overlay (`shell.openContextMenu`, `STRAT-PLUGIN-023`) for classic, Kando-style radial pie, marking mode, `Shift+Right-Click` fallback, and cross-plugin contributions with 32-item / depth-4 `Open with >` budgeting (keeping `ui/file_browser_context_menu.js` as a lazy fallback for older hosts), registers `open-in-files` (`Open in Files`) via `shell.registerAction` for `vault-file`/`vault-folder`/`nom-entity`, renders an in-window bottom status bar (item/byte summary, feedback banner, and Undo button), persists multi-window state via `context.state` (`version: 2`, migrating legacy v1 split snapshots) + `onCaptureCloseState`/`restoredState` (with legacy `restore_session` / `session_path` fallback), and trims transient caches and thumbnail object URLs via `trimPluginMemory()` and `visibilitychange`.
- **Host-mediated dual-mode I/O and Vault bridge:** Auto-detects Stratomicon's desktop System-FS API (`context.systemFs`, [stratomicon-host-api-extensions.md](specs/stratomicon-host-api-extensions.md)) once `system_fs:read` is approved in Settings -> Plugins, bridges in-vault and vault-to-external Desktop System-FS transfers through `context.files` (`ui/fs_adapter_vault_bridge.js`) to keep Stratomicon's Vault index synchronized, and falls back cleanly to Stratomicon Vault mode (`context.transport`, `context.files.createRawTextFile`, and `shell.openVaultFile` + Vault `Open externally`) before approval.

## 2. Host-Mediated Data and UI Flow

```mermaid
flowchart LR
    Shell["Stratomicon Tile App Shell (IframeSandbox / plugin-bridge/1)"] -->|"activate(context) + context.ui + context.state"| Entry["ui/stratomicon-files.js"]
    Entry --> Events["ui/file_browser_shell_events.js"]
    Entry --> Surfaces["ui/file_browser_shell_surfaces.js"]
    Entry --> Ctrl["ui/file_browser_controller.js"]
    Entry --> Inter["ui/file_browser_interactions.js"]
    Entry --> TransferDrag["ui/file_browser_transfer_drag.js"]
    Entry --> CtxMenu["ui/file_browser_context_menu.js"]
    Surfaces --> Commands["ui/file_browser_commands.js"]
    Surfaces --> SettingsSurf["ui/file_browser_settings_surface.js"]
    SettingsSurf --> SettingsView["ui/file_browser_settings_view.js"]
    Surfaces --> Pane["ui/file_browser_pane_view.js"]
    Surfaces --> Chrome["ui/file_browser_chrome_view.js"]
    Surfaces --> Insp["ui/file_browser_inspector_view.js"]
    Insp --> InspPrev["ui/file_browser_inspector_preview.js"]
    Inter --> Shortcuts["ui/file_browser_shortcuts.js"]
    Shortcuts --> NavHelp["ui/file_browser_navigation_helpers.js"]
    Shortcuts --> Virt["ui/file_browser_virtualizer.js"]
    Ctrl --> Actions["ui/file_browser_actions.js"]
    Ctrl --> Clip["ui/file_browser_clipboard.js"]
    Ctrl --> Links["ui/file_browser_links.js"]
    Ctrl --> Loader["ui/file_browser_loader.js"]
    Ctrl --> Ops["ui/file_browser_ops.js"]
    Ctrl --> Session["ui/file_browser_session.js"]
    Ctrl --> State["ui/file_browser_state.js"]
    Ctrl --> WorkspaceState["ui/file_browser_workspace_state.js"]
    Ctrl --> Adapter["ui/fs_adapter.js"]
    Clip --> Codec["ui/file_browser_transfer_codec.js"]
    TransferDrag --> Codec
    TransferDrag --> HitTest["ui/file_browser_transfer_hit_test.js"]
    WorkspaceState --> Workspace["ui/file_browser_workspace.js"]
    WorkspaceState --> Session
    WorkspaceState --> State
    Actions --> NavHelp
    Actions --> MenuAct["ui/file_browser_menu_actions.js"]
    Session --> NavHelp
    Session --> Model["ui/file_browser_model.js"]
    Model --> Workspace
    Model --> Sort["ui/file_browser_sort.js"]
    Model --> Paths["ui/file_browser_paths.js"]
    Paths --> PathSec["ui/file_browser_path_security.js"]
    Adapter -->|"when available"| SysFs["ui/fs_adapter_system_codec.js -> context.systemFs"]
    Adapter -->|"in-vault sync"| VaultBridge["ui/fs_adapter_vault_bridge.js -> context.files"]
    Adapter -->|"v1 fallback"| VaultFs["ui/fs_adapter_vault.js + fs_adapter_vault_ops.js"]
    Adapter --> Outcomes["ui/fs_adapter_outcome_helpers.js"]
    MenuAct --> Menus["ui/file_browser_menus.js"]
    Menus --> MenuPol["ui/file_browser_menu_policy.js"]
    Ops --> OpsHelp["ui/file_browser_ops_helpers.js"]
    Ops --> Transfer["ui/file_browser_transfer.js"]
    Pane --> PaneContent["ui/file_browser_pane_content.js"]
    PaneContent --> PaneItems["ui/file_browser_pane_items.js"]
    PaneContent --> Virt
    PaneContent --> Thumbs["ui/file_browser_thumbnails.js"]
    Thumbs --> ThumbBind["ui/file_browser_thumbnail_bindings.js"]
    Thumbs --> ThumbPol["ui/file_browser_thumbnail_policy.js"]
    Thumbs --> PrevCache["ui/file_browser_preview_cache.js"]
    PaneItems --> Icons["ui/file_icons.js"]
    Insp --> Thumbs
    Loader --> Thumbs
    Ctrl --> Thumbs
    CtxMenu --> Icons
```

### Host-Provided `stratomicon-ui` (`context.ui`, `STRAT-UIKIT 0.1.0-draft`)

Reusable, plugin-agnostic UI kit modules live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected into both direct and iframe-sandboxed plugins as deeply frozen 7-namespace `context.ui` (`version: "1.0.0"`) alongside host-loaded `stratomicon-ui.css` (`.skit-*` classes):

- `context.ui.components`: Composable safe-DOM `STRAT-UI` component builders (`createSurface`, `createCard`, `createButton`, `createIconButton`, `createInput`, `createSelect`, `createToggle`, `createBanner`, `createEmptyState`, etc.) extended via `.sf-*` classes.
- `context.ui.dom`: Safe DOM element builders, class composition (`composeClasses`), child mounting, SVG namespace icon factory (`stroke-width: 1.8`, canonical icon sizes), `<kbd>` badges, editable-target check, and bounding-rect utilities.
- `context.ui.theme`: `STRAT-UI` Tier 2 token map (`UI_TOKENS`), z-index ceiling constants (`UI_Z_INDEX`), live token snapshot readers, and validated plugin style scoping (`createStyleScope("sf")`).
- `context.ui.selection`: Multi-select state machine (`Click`, `Shift` range, `Ctrl` toggle, `Ctrl+Arrow` cursor move, `Ctrl+A`, ordered `getSelectedIds`, marquee rectangle hit-testing).
- `context.ui.pointerDrag`: Pointer-capture drag-and-drop controller with multi-item ghost, opt-in `enableCopyMode: true` Move vs `Ctrl`-Copy toggle, `sourceZone` tracking, edge auto-scroll, Escape cancel, and click suppression.
- `context.ui.overlays`: Safe-DOM Dialog, Prompt, Confirm, multi-choice conflict dialog (`choose` resolving `{ actionId, applyToAll }`), Anchored Popover, and Keyboard Shortcuts modal service.
- `context.ui.shortcuts`: Active-window and modal/menu guarded keyboard shortcut matcher and section catalog builder.

### Explorer Domain, Navigation, Transfer, and Views (`ui/`)

- `ui/file_browser_path_security.js`, `ui/file_browser_paths.js`, `ui/file_browser_ui_helpers.js`, `ui/file_browser_virtualizer.js`, `ui/file_browser_workspace.js`, `ui/file_browser_sort.js`, `ui/file_browser_navigation_helpers.js`, `ui/file_browser_model.js`, `ui/file_browser_thumbnail_policy.js`, `ui/file_browser_preview_cache.js`, `ui/file_browser_thumbnail_bindings.js`, and `ui/file_browser_thumbnails.js`: Layer-0 path/Unicode security validators and vault/system path helpers, `WeakMap`-cached style-scope and DOM micro-helpers, windowed virtualization (>200 entries) and 2D Grid/page geometry, single-window navigation/history/focus-state/serialization engine (with legacy v1 split migration), natural 5-mode directional sorter (`name`, `kind`, `newest`, `oldest`, `size`, `asc`/`desc`, `foldersFirst`) with `ext:` search parsing and zero-regex `<mark>` segmentation, incremental type-ahead jump, address `Tab` completion, pin reordering, session restore planning, selection byte summaries, config normalization, formatters, and Stratomicon central thumbnail + Tier B preview coordination (eligibility/URL policy, epoch-guarded singleflight preview LRU cache, bounded concurrency `max 4`, priority queue, ref-counted thumbnail LRU cache with deterministic `release()` revocation, post-mount shared `IntersectionObserver` pane scope, and strict error handling).
- `ui/file_icons.js` and `ui/file_browser_context_menu.js`: Safe-DOM monochrome UI icons (aligned with Stratomicon canonical icon names), Folio-aligned SVG placeholder cards, and lazy in-iframe fallback floating context menu with cascading submenus (`Open with >`), keyboard navigation, and viewport clamping for older hosts lacking `shell.openContextMenu`.
- `ui/fs_adapter_outcome_helpers.js`, `ui/fs_adapter_vault_ops.js`, `ui/fs_adapter_vault.js`, `ui/fs_adapter_system_codec.js`, `ui/fs_adapter_vault_bridge.js`, and `ui/fs_adapter.js`: Shared batch-outcome classification and canonical error normalization, dual-mode desktop System-FS adapter and codec (honoring Stratomicon `Settings -> File handling` on non-symlink files via `shell.openSystemFile` first when available, or legacy `shell.openVaultFile` fallback on older hosts, before `systemFs.openWithApp`), System-FS <-> Vault integrity bridge for in-vault and vault-to-external moves/copies, plus async Vault fallback (`files.createRawTextFile`, `shell.openVaultFile`, gated `canReveal`, policy-enforced transfers).
- `ui/file_browser_state.js`, `ui/file_browser_session.js`, `ui/file_browser_links.js`, `ui/file_browser_workspace_state.js`, `ui/file_browser_transfer_codec.js`, `ui/file_browser_transfer_hit_test.js`, `ui/file_browser_clipboard.js`, `ui/file_browser_menu_policy.js`, `ui/file_browser_menus.js`, `ui/file_browser_transfer.js`, `ui/file_browser_transfer_drag.js`, `ui/file_browser_batch_rename.js`, `ui/file_browser_batch_rename_modal.js`, `ui/file_browser_compress_dialog.js`, `ui/file_browser_ops_helpers.js`, `ui/file_browser_ops.js`, `ui/file_browser_loader.js`, `ui/file_browser_menu_actions.js`, `ui/file_browser_actions.js`, `ui/file_browser_controller.js`, `ui/file_browser_shortcuts.js`, and `ui/file_browser_interactions.js`: Indexed runtime state and cache trimming, config/pin/legacy-session persistence, `local_path` link resolution, per-vault `version: 2` multi-window `context.state` snapshot compaction and async directory reconciliation, shared transfer/clipboard entry codecs and DOM hit-testing helpers, `STRAT-PLUGIN-025` unified Shell clipboard controller (`context.shell.clipboard`, `windowShell.registerClipboardTarget`, dual in-vault Desktop offers, native OS file-list paste, sibling `.sf-item-cut` dimming), `STRAT-PLUGIN-023` host context-menu budgeting/context policy and menu builders, conflict-aware batch transfers, `STRAT-PLUGIN-024` host-brokered cross-window drag-and-drop controller (`stratomicon/vault-files`, `stratomicon/system-fs-entries`, dual in-vault offers, `app-docs` interop), batch multi-file rename planner and modal, Compress selection modal with `.zip`/`.tar.gz` format selector, file mutations and undo/redo, async directory/tree/watch loader, context-menu action bridge, UI actions, single-window controller, keyboard shortcuts (`Ctrl+[` / `Ctrl+]`, `Ctrl+L`, `Shift+F10` / `ContextMenu`) and type-ahead dispatch, and pane/sidebar interaction wiring.
- `ui/file_browser_inspector_preview.js`, `ui/file_browser_inspector_view.js`, `ui/file_browser_pane_items.js`, `ui/file_browser_pane_content.js`, `ui/file_browser_pane_view.js`, `ui/file_browser_settings_view.js`, `ui/file_browser_chrome_view.js`, `ui/file_browser_commands.js`, `ui/file_browser_settings_surface.js`, `ui/file_browser_shell_events.js`, `ui/file_browser_shell_surfaces.js`, `ui/stratomicon-files.js`, and `ui/stratomicon-files.css`: Multi-window Tile Window and drawer views, extracted Inspector Tier B preview rendering and List/Grid item DOM builders, virtualized content renderers with clickable List column headers and entry state badges, grouped sidebar chrome and standalone Settings card view/surface controllers, Command Palette (`shell.registerCommand`) + `STRAT-PLUGIN-023` contextual Action Registry (`shell.registerAction` `open-in-files`) registration and multi-window forwarding, reactive Core/Shell/sibling-window event subscriptions (`core:*`, `session-state:changed`, `shell:open-link`, `${pluginId}:*`), window/drawer surface mounts, lazy per-surface entrypoint exporting `activate(context)` and `trimPluginMemory()`, and theme-tokenized CSS.

## 3. Unidirectional Module DAG

Zero circular ES-module imports exist across `ui/` (enforced automatically by `scripts/check-rules.py` over comment-stripped static and dynamic imports):

- Layer 0: `ui/file_browser_path_security`, `ui/file_browser_thumbnail_bindings`, `ui/file_browser_ui_helpers`, `ui/file_browser_virtualizer`, `ui/file_browser_workspace`, `ui/fs_adapter_outcome_helpers`.
- Layer 1: `ui/file_browser_paths`, `ui/file_browser_settings_view`.
- Layer 2: `ui/file_browser_batch_rename`, `ui/file_browser_commands`, `ui/file_browser_menu_policy`, `ui/file_browser_navigation_helpers`, `ui/file_browser_sort`.
- Layer 3: `ui/file_browser_menus`, `ui/file_browser_model`, `ui/file_browser_thumbnail_policy`.
- Layer 4: `ui/file_browser_batch_rename_modal`, `ui/file_browser_compress_dialog`, `ui/file_browser_links`, `ui/file_browser_preview_cache`, `ui/file_browser_session`, `ui/file_browser_state`, `ui/file_browser_transfer`, `ui/file_icons`, `ui/fs_adapter_vault_ops`.
- Layer 5: `ui/file_browser_chrome_view`, `ui/file_browser_context_menu`, `ui/file_browser_thumbnails`, `ui/file_browser_transfer_codec`, `ui/file_browser_workspace_state`, `ui/fs_adapter_vault`.
- Layer 6: `ui/file_browser_clipboard`, `ui/file_browser_inspector_preview`, `ui/file_browser_menu_actions`, `ui/file_browser_pane_items`, `ui/file_browser_shell_events`, `ui/fs_adapter_system_codec`.
- Layer 7: `ui/file_browser_inspector_view`, `ui/file_browser_pane_content`, `ui/fs_adapter_vault_bridge`.
- Layer 8: `ui/file_browser_ops_helpers`, `ui/file_browser_pane_view`, `ui/fs_adapter`.
- Layer 9: `ui/file_browser_actions`, `ui/file_browser_loader`, `ui/file_browser_ops`, `ui/file_browser_settings_surface`, `ui/file_browser_shortcuts`, `ui/file_browser_transfer_hit_test`.
- Layer 10: `ui/file_browser_controller`, `ui/file_browser_interactions`, `ui/file_browser_transfer_drag`.
- Layer 11: `ui/file_browser_shell_surfaces`.
- Layer 12: `ui/stratomicon-files`.

## 4. Packaging Parity

Runtime files sit at repository root (`plugin.nom`, `rulesets/config.nom`, `ui/*`, 58 files total; `ui/kit/` is never bundled). `./scripts/pack-plugin.sh` builds a deterministic `.nomp` archive (`dist/plugins/stratomicon-files-0.17.0.nomp`) excluding `docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`, hidden dot-entries, and `*.nomp`. Unpacked directory and `.nomp` archive produce identical `stratomicon-plugin-sha256-v1` digests.

## 5. Open Design Boundaries

None. All previously deferred design boundaries are recorded and resolved in [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) through [ADR 0006](decisions/0006-local-path-link-handler.md).
