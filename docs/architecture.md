# Stratomicon Files Architecture

This document describes the desktop architecture of `stratomicon-files` (`0.1.0`), its pure vanilla ES-module UI consuming Stratomicon's host-provided 7-namespace `context.ui` (`stratomicon-ui`), its dual-mode filesystem adapter (`context.systemFs` with Vault v1 fallback), its `STRAT-PLUGIN 0.4.0` Tile App Shell and isolated external iframe sandbox integration, and remaining open design boundaries.

## 1. Purpose and Desktop Scope

`stratomicon-files` is an external (`origin external`) desktop file explorer plugin for Windows and Linux modeled on Folio, Omafile (`omarchy-omafile`), and Norton Commander dual-pane workflows:

- **Zero WASM, pure vanilla ES modules:** Ships as an inspectable `STRAT-PLUGIN 0.4.0` package (`RiskLevel::High`, `host_access` due to explicit desktop host permissions; zero WASM binary overhead, zero runtime npm dependencies, zero frontend build step; see [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md), [ADR 0002](decisions/0002-adopt-strat-plugin-030-and-system-fs.md), [ADR 0003](decisions/0003-host-provided-stratomicon-ui.md), and [ADR 0004](decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md)).
- **Tile App Shell window with plugin-owned split and tabs:** Mounts inside a `window_mode single`, `placement top` Tile Window (`stratomicon-files:files-browser`) inside Stratomicon's isolated `<iframe sandbox="allow-scripts">` (`plugin-bridge/1`). Manages internal vertical dual-pane split (`left` and `right` panes separated by a draggable/keyboard `.sf-split-gutter` in `[0.2, 0.8]`) and per-pane `.sf-tabbar` strips via `ui/file_browser_workspace.js`, keeping each pane's breadcrumb/address bar (`Ctrl+L` with `Tab`/`Shift+Tab` directory completion), inline search (`/` with `ext:...`, cancelable `jobId`, relative subpaths, and safe `<mark>` highlights), and view controls directly beneath its tabs.
- **Lazy per-surface iframe isolation:** `activate(context)` registers only `files-browser` (`window`) and `files-settings` (`settings`). Opening Settings mounts a standalone config card (`mountStandaloneSettingsSurface`) that communicates over `context.config` and `${pluginId}:config-updated` without booting the explorer runtime or registering `context.state`, preventing sibling-iframe state races.
- **Folio and Norton Commander surfaces:** Registers a combined Left drawer (`HOME`, `PINNED` with drag-to-pin and drag-reorder, `DEVICES`, `VIEWS`: `Recents`, `Trash`, plus sticky `?` shortcuts / view-cycle / Sort footer) and a Right Details Inspector drawer (`Symlink target`, `Opens with` selector) via `windowShell.registerDrawerView`, renders List/Expandable-Tree (clickable `Name`, `Size`, `Modified` column headers), Grid, and Columns/Details views with windowed virtualization (>200 entries) and safe-DOM SVG placeholders, renders cascading `Open with >` floating context menus inside the iframe (`ui/file_browser_context_menu.js`), renders an in-window bottom status bar (item/byte summary, feedback banner, and Undo button), persists workspace state via `context.state` + `onCaptureCloseState`/`restoredState` (with legacy `restore_session` fallback), and trims transient caches via `trimPluginMemory()` and `visibilitychange`.
- **Host-mediated dual-mode I/O:** Auto-detects Stratomicon's desktop System-FS API (`context.systemFs`, [stratomicon-host-api-extensions.md](specs/stratomicon-host-api-extensions.md)) once `system_fs:read` is approved in Settings -> Plugins, and falls back cleanly to Stratomicon Vault mode (`context.transport`, `context.files.createRawTextFile`, and `shell.openVaultFile` + Vault `Open externally`) before approval.

## 2. Host-Mediated Data and UI Flow

```mermaid
flowchart LR
    Shell["Stratomicon Tile App Shell (IframeSandbox / plugin-bridge/1)"] -->|"activate(context) + context.ui + context.state"| Entry["ui/stratomicon-files.js"]
    Entry --> Events["ui/file_browser_shell_events.js"]
    Entry --> Surfaces["ui/file_browser_shell_surfaces.js"]
    Entry --> Ctrl["ui/file_browser_controller.js"]
    Entry --> Inter["ui/file_browser_interactions.js"]
    Entry --> CtxMenu["ui/file_browser_context_menu.js"]
    Surfaces --> Pane["ui/file_browser_pane_view.js"]
    Surfaces --> Chrome["ui/file_browser_chrome_view.js"]
    Surfaces --> Insp["ui/file_browser_inspector_view.js"]
    Inter --> Shortcuts["ui/file_browser_shortcuts.js"]
    Shortcuts --> NavHelp["ui/file_browser_navigation_helpers.js"]
    Shortcuts --> Virt["ui/file_browser_virtualizer.js"]
    Ctrl --> Actions["ui/file_browser_actions.js"]
    Ctrl --> Loader["ui/file_browser_loader.js"]
    Ctrl --> Ops["ui/file_browser_ops.js"]
    Ctrl --> Session["ui/file_browser_session.js"]
    Ctrl --> State["ui/file_browser_state.js"]
    Ctrl --> WorkspaceState["ui/file_browser_workspace_state.js"]
    Ctrl --> Adapter["ui/fs_adapter.js"]
    WorkspaceState --> Workspace["ui/file_browser_workspace.js"]
    WorkspaceState --> Session
    WorkspaceState --> State
    Actions --> NavHelp
    Actions --> MenuAct["ui/file_browser_menu_actions.js"]
    Session --> NavHelp
    Session --> Model["ui/file_browser_model.js"]
    Model --> Workspace
    Model --> Sort["ui/file_browser_sort.js"]
    Adapter -->|"when available"| SysFs["ui/fs_adapter_system_codec.js -> context.systemFs"]
    Adapter -->|"v1 fallback"| VaultFs["ui/fs_adapter_vault.js + fs_adapter_vault_ops.js"]
    MenuAct --> Menus["ui/file_browser_menus.js"]
    Ops --> OpsHelp["ui/file_browser_ops_helpers.js"]
    Ops --> Transfer["ui/file_browser_transfer.js"]
    Pane --> PaneContent["ui/file_browser_pane_content.js"]
    PaneContent --> Virt
    PaneContent --> Insp
    PaneContent --> Icons["ui/file_icons.js"]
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

### Explorer Domain, Workspace, and Views (`ui/`)

- `ui/file_browser_paths.js`, `ui/file_browser_ui_helpers.js`, `ui/file_browser_virtualizer.js`, `ui/file_browser_workspace.js`, `ui/file_browser_sort.js`, `ui/file_browser_navigation_helpers.js`, and `ui/file_browser_model.js`: Path security validators (vault + Windows/Linux system paths), `WeakMap`-cached style-scope and DOM micro-helpers, windowed virtualization (>200 entries) and 2D Grid/page geometry, plugin-owned dual-pane tab/history/focus-state/serialization engine, natural 5-mode directional sorter (`name`, `kind`, `newest`, `oldest`, `size`, `asc`/`desc`, `foldersFirst`) with `ext:` search parsing and zero-regex `<mark>` segmentation, incremental type-ahead jump, address `Tab` completion, pin reordering, session restore planning, selection byte summaries, config normalization, and formatters.
- `ui/file_icons.js` and `ui/file_browser_context_menu.js`: Safe-DOM monochrome UI icons, Folio-aligned SVG placeholder cards, and in-iframe floating context menu with cascading submenus (`Open with >`), keyboard navigation, and viewport clamping.
- `ui/fs_adapter_vault_ops.js`, `ui/fs_adapter_vault.js`, `ui/fs_adapter_system_codec.js`, and `ui/fs_adapter.js`: Dual-mode desktop System-FS adapter and codec (honoring Stratomicon `Settings -> File handling` via `shell.openVaultFile` for in-vault files and optional `shell.openSystemFile` for out-of-vault files before `systemFs.openWithApp`), plus async Vault fallback (`files.createRawTextFile`, `shell.openVaultFile`, gated `canReveal`, policy-enforced transfers).
- `ui/file_browser_state.js`, `ui/file_browser_session.js`, `ui/file_browser_workspace_state.js`, `ui/file_browser_menus.js`, `ui/file_browser_transfer.js`, `ui/file_browser_ops_helpers.js`, `ui/file_browser_ops.js`, `ui/file_browser_loader.js`, `ui/file_browser_menu_actions.js`, `ui/file_browser_actions.js`, `ui/file_browser_controller.js`, `ui/file_browser_shortcuts.js`, and `ui/file_browser_interactions.js`: Indexed runtime state and cache trimming, config/pin/legacy-session persistence, per-vault `context.state` snapshot compaction and async directory reconciliation, menus, conflict-aware batch transfers, file mutations and undo/redo, async directory/tree/watch loader, context-menu action bridge, UI actions, workspace/split controller, keyboard shortcuts (`Ctrl+[` / `Ctrl+]`, `Ctrl+L`) and type-ahead dispatch, and drag/marquee/tab-bar wiring.
- `ui/file_browser_inspector_view.js`, `ui/file_browser_pane_content.js`, `ui/file_browser_pane_view.js`, `ui/file_browser_chrome_view.js`, `ui/file_browser_shell_events.js`, `ui/file_browser_shell_surfaces.js`, `ui/stratomicon-files.js`, and `ui/stratomicon-files.css`: Tile Window and drawer views, per-pane tab strip + virtualized content renderers with clickable List column headers and entry state badges, grouped sidebar chrome, reactive Core/Shell event subscriptions (`core:*`, `session-state:changed`, `${pluginId}:config-updated`), window/drawer/command/standalone-settings surface mounts, lazy per-surface entrypoint exporting `activate(context)` and `trimPluginMemory()`, and theme-tokenized CSS.

## 3. Unidirectional Module DAG

Zero circular ES-module imports exist across `ui/` (enforced automatically by `scripts/check-rules.py`):

- Layer 0: `ui/file_browser_paths`, `ui/file_browser_ui_helpers`, `ui/file_browser_virtualizer`, `ui/file_browser_workspace`.
- Layer 1: `ui/file_browser_menus`, `ui/file_browser_navigation_helpers`, `ui/file_browser_sort`.
- Layer 2: `ui/file_browser_model`.
- Layer 3: `ui/file_browser_session`, `ui/file_browser_state`, `ui/file_browser_transfer`, `ui/file_icons`, `ui/fs_adapter_vault_ops`.
- Layer 4: `ui/file_browser_chrome_view`, `ui/file_browser_context_menu`, `ui/file_browser_inspector_view`, `ui/file_browser_workspace_state`, `ui/fs_adapter_vault`.
- Layer 5: `ui/file_browser_menu_actions`, `ui/file_browser_ops_helpers`, `ui/file_browser_pane_content`, `ui/fs_adapter_system_codec`.
- Layer 6: `ui/file_browser_ops`, `ui/file_browser_pane_view`, `ui/fs_adapter`.
- Layer 7: `ui/file_browser_actions`, `ui/file_browser_loader`, `ui/file_browser_shortcuts`.
- Layer 8: `ui/file_browser_controller`, `ui/file_browser_interactions`.
- Layer 9: `ui/file_browser_shell_events`, `ui/file_browser_shell_surfaces`.
- Layer 10: `ui/stratomicon-files`.

## 4. Packaging Parity

Runtime files sit at repository root (`plugin.nom`, `rulesets/config.nom`, `ui/*`, 36 files total; `ui/kit/` is never bundled). `./scripts/pack-plugin.sh` builds a deterministic `.nomp` archive (`dist/plugins/stratomicon-files-0.1.0.nomp`) excluding `docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`, hidden dot-entries, and `*.nomp`. Unpacked directory and `.nomp` archive produce identical `stratomicon-plugin-sha256-v1` digests.

## 5. Remaining Open Design Boundaries

- **Real file content previews:** Deferred until the preview mechanism (native thumbnails, plugin file handlers, or safe bounded readers) is chosen; SVG placeholders are used meanwhile.
- **Local path `link_handler` (`local_path`):** Deferred until explicitly requested by the user.
