# ADR 0004: Adopt `STRAT-PLUGIN 0.4.0` Tile App Shell and External Iframe Sandbox

- **Status:** Accepted
- **Superseded in part by:** [ADR 0005](0005-multi-window-and-cross-window-transfer.md), [ADR 0006](0006-local-path-link-handler.md), [ADR 0007](0007-adopt-strat-plugin-050-and-dev-sdk.md)
- **Date:** 2026-12-27
- **Scope:** `stratomicon-files` (`0.1.0`) adapting to upstream `akjir/stratomicon` Tile App Shell (`STRAT-PLUGIN 0.4.0`)

## Context

Upstream Stratomicon replaced its legacy 7-region App Shell (`ribbon`, `viewport`, `left_panel`, `left_panel_footer`, `right_panel`, `status_bar`, `settings`) with a tiling window manager (`Tile App Shell`, `STRAT-PLUGIN 0.4.0`) and isolated every external (`origin external`) plugin surface into its own `<iframe sandbox="allow-scripts">` connected over `MessageChannel` (`plugin-bridge/1`).

Breaking upstream changes affecting `stratomicon-files`:
- `plugin_spec 0.4.0` restricts UI slots to `window` and `settings`; legacy slot regions, `registerViewport`, `registerRibbonAction`, `registerLeftPanelView`, `registerLeftPanelFooter`, `registerRightPanelView`, `registerStatusItem`, `setTabsState`, `setViewportSplit`, `setFocusedViewportPane`, `showContextMenu`, `showDialog`/`showPrompt`/`showConfirm`/`showPopover`, `setStatus`, and `viewport:*` / `panel:toggled` / `vault:opened` events were removed.
- `STRAT-RULESET` plugin config directives now use canonical `::` namespacing (`stratomicon-files::config` instead of `stratomicon-files_config`).
- `context.ui` (`stratomicon-ui`) dropped the `splitWorkspace` namespace (7 frozen namespaces remain: `components`, `dom`, `overlays`, `pointerDrag`, `selection`, `shortcuts`, `theme`).
- `shell.getPlatformCapabilities()` and `shell.getVaultSnapshot()` became async RPCs inside the external iframe bridge, `context.files.createRawTextFile` replaced `saveRawTextFile` for new file creation, `shell.openVaultFile` opens Vault files inside Stratomicon, and `transport.revealFileInExplorer` is unavailable over `plugin-bridge/1`.
- The Tile App Shell reserves `Alt+ArrowLeft`, `Alt+ArrowRight`, and `Alt+D` for host window focus and cycling.
- Because Stratomicon mounts each `window` and `settings` slot in an independent iframe, eagerly booting the explorer runtime and registering `context.state` inside `activate()` would cause the Settings iframe to overwrite or race with the explorer window's persisted session state.

## Decisions

1. **Upgrade to `STRAT-PLUGIN 0.4.0` Tile Window (`window_mode single`, `placement top`) and isolated Settings slot:**
   - Declare `plugin_spec 0.4.0` with two slots: `slot-window` (`id files-browser`, `region window`, `icon folder`, `window_mode single`, `placement top`, `min_width 360`, `min_height 260`, `default false`, `order 35`) and `slot-settings` (`id files-settings`, `region settings`, `order 40`).
   - Update `rulesets/config.nom` directive to `stratomicon-files::config`.
   - Split `activate(context)` into lazy per-surface mounts: `files-browser` boots the full explorer runtime (attaching Left Places + sticky footer drawer and Right Details Inspector drawer via `windowShell.registerDrawerView`, Command Palette commands via `shell.registerCommand`, external drops via `windowShell.onExternalFileDrop`, close-state capture via `windowShell.onCaptureCloseState`, and `context.state` provider registration), while `files-settings` mounts a lightweight standalone Settings card communicating config updates over `context.config` and `${pluginId}:config-updated` without touching `context.state`.
2. **Keep plugin-owned internal dual-pane vertical split, per-pane tabs, and in-iframe floating context menu:**
   - Implement `ui/file_browser_workspace.js` (Layer 1 pure dual-pane tab/history/focus-state/serialization engine replacing removed `context.ui.splitWorkspace`) and render compact per-pane `.sf-tabbar` strips, a draggable and keyboard-accessible `.sf-split-gutter` (`0.2..0.8`), and an in-window `.sf-status-bar` (item/byte summary, feedback banner, and Undo button) inside the `files-browser` Tile Window so Norton Commander `F5`/`F6` and cross-pane drag-and-drop remain intact inside one window.
   - Implement `ui/file_browser_context_menu.js` (safe-DOM floating menu with cascading `Open with >` submenu, viewport clamping, keyboard navigation, and shortcut suspension) replacing removed `shell.showContextMenu`.
3. **Rebind conflicting `Alt+` navigation shortcuts to avoid Tile App Shell collisions:**
   - Rebind History Back / Forward from `Alt+ArrowLeft` / `Alt+ArrowRight` to `Ctrl+[` / `Ctrl+]`, and remove the `Alt+D` address-bar alias (retaining `Ctrl+L` and `Alt+Home`) so Stratomicon's reserved `Alt+` window shortcuts remain unblocked.
4. **Route primary Vault file open to `shell.openVaultFile` and defer `local_path` `link_handler`:**
   - Double-clicking or pressing `Enter` on a Vault file invokes `shell.openVaultFile(relativePath)`, while retaining `Open externally` in the Vault file context menu (`transport.openFileExternally`).
   - Defer registering a `link_handler` for `local_path` until explicitly requested.

## Consequences

- `stratomicon-files` runs unmodified inside Stratomicon's real `createShellHost` + `IframeSandbox` (`plugin-bridge/1`) with full `context.state` persistence across restarts and zero sibling-iframe state races.
- Runtime package grows from 34 to 36 files (adding `ui/file_browser_workspace.js` and `ui/file_browser_context_menu.js`), remaining pure vanilla ES modules with zero build step and zero WASM.
- `stratomicon-files` now targets Stratomicon `STRAT-PLUGIN 0.4.0` (`Tile App Shell`) and 7-namespace `context.ui`.
