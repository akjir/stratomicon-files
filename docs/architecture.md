# Stratomicon Files Architecture

This document describes the desktop architecture of `stratomicon-files` (`0.1.0`), its pure vanilla ES-module UI and standalone `ui/kit/` layer, its dual-mode filesystem adapter (`context.systemFs` with Vault v1 fallback), its Stratomicon App Shell vertical-split integration, and remaining open design boundaries.

## 1. Purpose and Desktop Scope

`stratomicon-files` is an external (`origin external`) desktop file explorer plugin for Windows and Linux modeled on Folio, Omafile (`omarchy-omafile`), and Norton Commander dual-pane workflows:

- **Zero WASM, pure vanilla ES modules:** Ships as an inspectable `STRAT-PLUGIN 0.3.0` package (`RiskLevel::High`, `host_access` due to explicit desktop host permissions; zero WASM binary overhead, zero runtime npm dependencies, zero frontend build step; see [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) and [ADR 0002](decisions/0002-adopt-strat-plugin-030-and-system-fs.md)).
- **Vertical split and tabbed panes:** Uses Stratomicon's native `splittable: true` Viewport (`left` and `right` panes), `onExternalFileDrop`, and pane-aware Shell Titlebar tabs (`setTabsState`), placing each pane's breadcrumb/address bar (`Ctrl+L`), inline search (`/` with `ext:...` and cancelable `jobId`), and view controls directly beneath its tabs.
- **Folio and Norton Commander surfaces:** Provides Left panel places (`HOME` + `VIEWS`: `Recents`, `Trash`), Left panel footer (`?` shortcuts modal, List/Grid/Columns view cycle, Sort popover), List/Expandable-Tree, Grid, and Columns/Details views with safe-DOM SVG placeholders, Right panel Inspector (with `Symlink target` and `Opens with` selector), Status bar summary, and Settings options.
- **Host-mediated dual-mode I/O:** Auto-detects Stratomicon's desktop System-FS API (`context.systemFs`, [stratomicon-host-api-extensions.md](specs/stratomicon-host-api-extensions.md)) once `system_fs:read` is approved in Settings -> Plugins, and falls back cleanly to Stratomicon Vault mode (`context.transport` + `context.files`) before approval.

## 2. Host-Mediated Data and UI Flow

```mermaid
flowchart LR
    Shell["Stratomicon App Shell"] -->|"activate(context)"| Entry["ui/stratomicon-files.js"]
    Entry --> Ctrl["ui/file_browser_controller.js"]
    Entry --> Inter["ui/file_browser_interactions.js"]
    Entry --> Pane["ui/file_browser_pane_view.js"]
    Entry --> Chrome["ui/file_browser_chrome_view.js"]
    Entry --> Kit["ui/kit/* (Standalone UI Kit)"]
    Ctrl --> Actions["ui/file_browser_actions.js"]
    Ctrl --> Loader["ui/file_browser_loader.js"]
    Ctrl --> Ops["ui/file_browser_ops.js"]
    Ctrl --> Adapter["ui/fs_adapter.js"]
    Adapter -->|"when available"| SysFs["context.systemFs (Desktop Host API)"]
    Adapter -->|"v1 fallback"| VaultFs["ui/fs_adapter_vault.js -> context.transport / context.files"]
    Actions --> Menus["ui/file_browser_menus.js"]
    Pane --> Insp["ui/file_browser_inspector_view.js"]
    Pane --> Icons["ui/file_icons.js"]
```

### Standalone Vanilla UI Kit (`ui/kit/`)

Reusable, plugin-agnostic ES modules designed for extraction and sharing with `app-base` and future Stratomicon plugins:

- `ui/kit/dom_helpers.js`: Safe DOM element builders, SVG namespace icon factory, `<kbd>` badges, and bounding-rect utilities.
- `ui/kit/split_workspace.js`: Dual-pane `left`/`right` tab state manager compatible with `ShellTabsState`, cross-pane `onMoveTab`, empty-pane collapse, and per-tab history stacks.
- `ui/kit/selection_engine.js`: Multi-select state machine (`Click`, `Shift` range, `Ctrl` toggle, `Ctrl+Arrow` cursor move, `Ctrl+A`, marquee rectangle hit-testing).
- `ui/kit/pointer_drag.js`: Pointer-capture drag-and-drop controller with multi-item ghost, live Move vs `Ctrl`-Copy toggle, edge auto-scroll, Escape cancel, and click suppression.
- `ui/kit/overlay_service.js`: Dialog, Prompt, Confirm, multi-choice conflict dialog (`choose`), Anchored Popover, and Keyboard Shortcuts modal facade delegating to Shell dialog/popover primitives when present.
- `ui/kit/shortcut_manager.js`: Active-viewport and `isModalOpen()` guarded keyboard shortcut matcher.

### Explorer Domain and Views (`ui/`)

- `ui/file_browser_paths.js` and `ui/file_browser_model.js`: Path security validators (vault + Windows/Linux system paths), breadcrumbs, `ext:` search parser, 5-mode sorter (`name`, `kind`, `newest`, `oldest`, `size`, `foldersFirst`), config normalizer, and formatters.
- `ui/file_icons.js`: Safe-DOM monochrome UI icons and large Folio-aligned SVG placeholder cards (folder silhouettes and extension-badged file cards).
- `ui/fs_adapter.js` and `ui/fs_adapter_vault.js`: Dual-mode desktop System-FS adapter and Vault v1 directory projection fallback.
- `ui/file_browser_menus.js`, `ui/file_browser_transfer.js`, `ui/file_browser_ops.js`, `ui/file_browser_actions.js`, `ui/file_browser_loader.js`, `ui/file_browser_controller.js`, `ui/file_browser_interactions.js`: Menus, conflict-aware batch transfers, file mutations/undo, UI actions, async directory/tree/watch loader, workspace/split controller, drag/marquee/shortcut wiring.
- `ui/file_browser_inspector_view.js`, `ui/file_browser_pane_view.js`, `ui/file_browser_chrome_view.js`, `ui/stratomicon-files.js`, `ui/stratomicon-files.css`: App Shell views, entrypoint, and theme-tokenized CSS.

## 3. Unidirectional Module DAG

Zero circular ES-module imports exist across `ui/` and `ui/kit/` (enforced automatically by `scripts/check-rules.py`):

- Layer 0: `ui/kit/dom_helpers`, `ui/kit/split_workspace`, `ui/kit/selection_engine`, `ui/kit/pointer_drag`, `ui/file_browser_paths`.
- Layer 1: `ui/kit/overlay_service`, `ui/kit/shortcut_manager`, `ui/file_browser_model`.
- Layer 2: `ui/file_icons`, `ui/fs_adapter_vault`, `ui/file_browser_menus`, `ui/file_browser_transfer`.
- Layer 3: `ui/fs_adapter`, `ui/file_browser_inspector_view`, `ui/file_browser_chrome_view`.
- Layer 4: `ui/file_browser_pane_view`, `ui/file_browser_ops`.
- Layer 5: `ui/file_browser_actions`, `ui/file_browser_loader`.
- Layer 6: `ui/file_browser_controller`.
- Layer 7: `ui/file_browser_interactions`.
- Layer 8: `ui/stratomicon-files`.

## 4. Packaging Parity

Runtime files sit at repository root (`plugin.nom`, `rulesets/config.nom`, `ui/*`, `ui/kit/*`). `./scripts/pack-plugin.sh` builds a deterministic `.nomp` archive (`dist/plugins/stratomicon-files-0.1.0.nomp`) excluding `docs/`, `images/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`, hidden dot-entries, and `*.nomp`. Unpacked directory and `.nomp` archive produce identical `stratomicon-plugin-sha256-v1` digests.

## 5. Remaining Open Design Boundaries

- **Real file content previews:** Deferred until the preview mechanism (native thumbnails, plugin file handlers, or safe bounded readers) is chosen; SVG placeholders are used meanwhile.
- **Shell Region 7 (`bottom_panel`):** Unused until Stratomicon wires `UiRegion::BottomPanel` into `frontend/shell_plugins.js`.
