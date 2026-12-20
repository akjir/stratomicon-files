# Stratomicon Files Architecture

This document describes the desktop architecture of `stratomicon-files` (`0.1.0`), its pure vanilla ES-module UI consuming Stratomicon's host-provided `context.ui` (`stratomicon-ui`), its dual-mode filesystem adapter (`context.systemFs` with Vault v1 fallback), its Stratomicon App Shell vertical-split integration, and remaining open design boundaries.

## 1. Purpose and Desktop Scope

`stratomicon-files` is an external (`origin external`) desktop file explorer plugin for Windows and Linux modeled on Folio, Omafile (`omarchy-omafile`), and Norton Commander dual-pane workflows:

- **Zero WASM, pure vanilla ES modules:** Ships as an inspectable `STRAT-PLUGIN 0.3.0` package (`RiskLevel::High`, `host_access` due to explicit desktop host permissions; zero WASM binary overhead, zero runtime npm dependencies, zero frontend build step; see [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md), [ADR 0002](decisions/0002-adopt-strat-plugin-030-and-system-fs.md), and [ADR 0003](decisions/0003-host-provided-stratomicon-ui.md)).
- **Vertical split and tabbed panes:** Uses Stratomicon's native `splittable: true` Viewport (`left` and `right` panes), `onExternalFileDrop`, and pane-aware Shell Titlebar tabs (`setTabsState`), placing each pane's breadcrumb/address bar (`Ctrl+L`), inline search (`/` with `ext:...` and cancelable `jobId`), and view controls directly beneath its tabs.
- **Folio and Norton Commander surfaces:** Provides Left panel places (`HOME` + `VIEWS`: `Recents`, `Trash`), Left panel footer (`?` shortcuts modal, List/Grid/Columns view cycle, Sort popover), List/Expandable-Tree, Grid, and Columns/Details views with safe-DOM SVG placeholders, Right panel Inspector (with `Symlink target` and `Opens with` selector), Status bar summary, and Settings options.
- **Host-mediated dual-mode I/O:** Auto-detects Stratomicon's desktop System-FS API (`context.systemFs`, [stratomicon-host-api-extensions.md](specs/stratomicon-host-api-extensions.md)) once `system_fs:read` is approved in Settings -> Plugins, and falls back cleanly to Stratomicon Vault mode (`context.transport` + `context.files`) before approval.

## 2. Host-Mediated Data and UI Flow

```mermaid
flowchart LR
    Shell["Stratomicon App Shell"] -->|"activate(context) + context.ui"| Entry["ui/stratomicon-files.js"]
    Entry --> Surfaces["ui/file_browser_shell_surfaces.js"]
    Entry --> Ctrl["ui/file_browser_controller.js"]
    Entry --> Inter["ui/file_browser_interactions.js"]
    Surfaces --> Pane["ui/file_browser_pane_view.js"]
    Surfaces --> Chrome["ui/file_browser_chrome_view.js"]
    Surfaces --> Insp["ui/file_browser_inspector_view.js"]
    Inter --> Shortcuts["ui/file_browser_shortcuts.js"]
    Ctrl --> Actions["ui/file_browser_actions.js"]
    Ctrl --> Loader["ui/file_browser_loader.js"]
    Ctrl --> Ops["ui/file_browser_ops.js"]
    Ctrl --> State["ui/file_browser_state.js"]
    Ctrl --> Adapter["ui/fs_adapter.js"]
    Adapter -->|"when available"| SysFs["ui/fs_adapter_system_codec.js -> context.systemFs"]
    Adapter -->|"v1 fallback"| VaultFs["ui/fs_adapter_vault.js + fs_adapter_vault_ops.js"]
    Actions --> MenuAct["ui/file_browser_menu_actions.js"]
    MenuAct --> Menus["ui/file_browser_menus.js"]
    Ops --> OpsHelp["ui/file_browser_ops_helpers.js"]
    Ops --> Transfer["ui/file_browser_transfer.js"]
    Pane --> PaneContent["ui/file_browser_pane_content.js"]
    PaneContent --> Insp
    PaneContent --> Icons["ui/file_icons.js"]
```

### Host-Provided `stratomicon-ui` (`context.ui`, `STRAT-UIKIT 0.1.0-draft`)

Reusable, plugin-agnostic UI kit modules live in Stratomicon (`stratomicon/frontend/stratomicon-ui/`) and are injected as deeply frozen 8-namespace `context.ui` (`version: "1.0.0"`) alongside host-loaded `stratomicon-ui.css` (`.skit-*` classes):

- `context.ui.components`: Composable safe-DOM `STRAT-UI` component builders (`createSurface`, `createCard`, `createButton`, `createIconButton`, `createInput`, `createSelect`, `createToggle`, `createBanner`, `createEmptyState`, etc.) extended via `.sf-*` classes.
- `context.ui.dom`: Safe DOM element builders, class composition (`composeClasses`), child mounting, SVG namespace icon factory (`stroke-width: 1.8`, canonical icon sizes), `<kbd>` badges, editable-target check, and bounding-rect utilities.
- `context.ui.theme`: `STRAT-UI` Tier 2 token map (`UI_TOKENS`), z-index ceiling constants (`UI_Z_INDEX`), live token snapshot readers, and validated plugin style scoping (`createStyleScope("sf")`).
- `context.ui.splitWorkspace`: Domain-agnostic dual-pane `left`/`right` tab state manager compatible with `ShellTabsState` using `UiWorkspaceLocation` (`key`/`data`), plugin-owned `tab.state` (`createTabState`/`cloneTabState`/`onNavigateTab`), per-history focus state (`getHistoryState`/`setHistoryState`), `closeOtherTabs`, cross-pane `onMoveTab`, and empty-pane collapse (`tabIdPrefix: "sf-tab"`, `defaultTitle: "Files"`).
- `context.ui.selection`: Multi-select state machine (`Click`, `Shift` range, `Ctrl` toggle, `Ctrl+Arrow` cursor move, `Ctrl+A`, ordered `getSelectedIds`, marquee rectangle hit-testing).
- `context.ui.pointerDrag`: Pointer-capture drag-and-drop controller with multi-item ghost, opt-in `enableCopyMode: true` Move vs `Ctrl`-Copy toggle, `sourceZone` tracking, edge auto-scroll, Escape cancel, and click suppression.
- `context.ui.overlays`: Dialog, Prompt, Confirm, multi-choice conflict dialog (`choose` resolving `{ actionId, applyToAll }`), Anchored Popover, and Keyboard Shortcuts modal facade delegating to Shell dialog/popover primitives when present.
- `context.ui.shortcuts`: Active-viewport and `isModalOpen()` guarded keyboard shortcut matcher and section catalog builder.

### Explorer Domain and Views (`ui/`)

- `ui/file_browser_paths.js`, `ui/file_browser_ui_helpers.js`, and `ui/file_browser_model.js`: Path security validators (vault + Windows/Linux system paths), `WeakMap`-cached style-scope and DOM micro-helpers, breadcrumbs, `ext:` search parser, 5-mode sorter (`name`, `kind`, `newest`, `oldest`, `size`, `foldersFirst`), config normalizer, and formatters.
- `ui/file_icons.js`: Safe-DOM monochrome UI icons and large Folio-aligned SVG placeholder cards (folder silhouettes and extension-badged file cards).
- `ui/fs_adapter_vault_ops.js`, `ui/fs_adapter_vault.js`, `ui/fs_adapter_system_codec.js`, and `ui/fs_adapter.js`: Dual-mode desktop System-FS adapter and codec, plus Vault v1 directory projection and policy-enforced transfer fallback.
- `ui/file_browser_state.js`, `ui/file_browser_menus.js`, `ui/file_browser_transfer.js`, `ui/file_browser_ops_helpers.js`, `ui/file_browser_ops.js`, `ui/file_browser_loader.js`, `ui/file_browser_menu_actions.js`, `ui/file_browser_actions.js`, `ui/file_browser_controller.js`, `ui/file_browser_shortcuts.js`, and `ui/file_browser_interactions.js`: Indexed runtime state, menus, conflict-aware batch transfers, file mutations and undo/redo, async directory/tree/watch loader, context-menu action bridge, UI actions, workspace/split controller, keyboard shortcuts, and drag/marquee wiring.
- `ui/file_browser_inspector_view.js`, `ui/file_browser_pane_content.js`, `ui/file_browser_pane_view.js`, `ui/file_browser_chrome_view.js`, `ui/file_browser_shell_surfaces.js`, `ui/stratomicon-files.js`, and `ui/stratomicon-files.css`: App Shell views, indexed pane content renderers, surface mounts and reactive event subscriptions, entrypoint, and theme-tokenized CSS.

## 3. Unidirectional Module DAG

Zero circular ES-module imports exist across `ui/` (enforced automatically by `scripts/check-rules.py`):

- Layer 0: `ui/file_browser_paths`, `ui/file_browser_ui_helpers`.
- Layer 1: `ui/file_browser_model`.
- Layer 2: `ui/file_icons`, `ui/fs_adapter_vault_ops`, `ui/file_browser_menus`, `ui/file_browser_transfer`.
- Layer 3: `ui/fs_adapter_vault`, `ui/file_browser_inspector_view`, `ui/file_browser_chrome_view`.
- Layer 4: `ui/fs_adapter_system_codec`, `ui/file_browser_pane_content`, `ui/file_browser_state`.
- Layer 5: `ui/fs_adapter`, `ui/file_browser_pane_view`, `ui/file_browser_ops_helpers`.
- Layer 6: `ui/file_browser_ops`, `ui/file_browser_loader`, `ui/file_browser_menu_actions`.
- Layer 7: `ui/file_browser_actions`, `ui/file_browser_shortcuts`.
- Layer 8: `ui/file_browser_controller`, `ui/file_browser_interactions`.
- Layer 9: `ui/file_browser_shell_surfaces`.
- Layer 10: `ui/stratomicon-files`.

## 4. Packaging Parity

Runtime files sit at repository root (`plugin.nom`, `rulesets/config.nom`, `ui/*`, 28 files total; `ui/kit/` is never bundled). `./scripts/pack-plugin.sh` builds a deterministic `.nomp` archive (`dist/plugins/stratomicon-files-0.1.0.nomp`) excluding `docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`, hidden dot-entries, and `*.nomp`. Unpacked directory and `.nomp` archive produce identical `stratomicon-plugin-sha256-v1` digests.

## 5. Remaining Open Design Boundaries

- **Real file content previews:** Deferred until the preview mechanism (native thumbnails, plugin file handlers, or safe bounded readers) is chosen; SVG placeholders are used meanwhile.
- **Shell Region 7 (`bottom_panel`):** Unused until Stratomicon wires `UiRegion::BottomPanel` into `frontend/shell_plugins.js`.
