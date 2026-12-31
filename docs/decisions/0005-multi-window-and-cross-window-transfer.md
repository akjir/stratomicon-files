# ADR 0005: Multi-Window Explorer and Cross-Window Drag and Drop

- **Status:** Accepted
- **Superseded in part by:** [ADR 0007](0007-adopt-strat-plugin-050-and-dev-sdk.md)
- **Date:** 2026-12-27
- **Scope:** `stratomicon-files` (`0.1.0`) adopting Stratomicon Tile Shell `window_mode multi` and `STRAT-PLUGIN-024` cross-window drag and drop

## Context

`ADR 0004` preserved a plugin-owned internal vertical dual-pane split and per-pane tab strips inside a single `window_mode single` Tile Window because Stratomicon did not yet support cross-window drag and drop across isolated plugin iframes.

Stratomicon now implements `STRAT-PLUGIN-024` (`windowShell.startDrag` and `windowShell.registerDropTarget` across `IframeSandbox` `plugin-bridge/1`), enabling host-brokered drag and drop across sibling plugin windows and Core windows such as the Vault Workspace (`app-docs`). Keeping redundant tabs and an internal split inside `stratomicon-files` duplicates the Tile App Shell window manager, adds nested navigation complexity, and diverges from native multi-window workflows.

## Decisions

1. **Switch `files-browser` to `window_mode multi` and remove internal tabs and split:**
   - Declare `window_mode multi` on `slot-window` (`files-browser`) in `plugin.nom`.
   - Remove all internal tab strips (`.sf-tabbar`), vertical split containers (`.sf-split-shell`, `.sf-split-gutter`), opposite-pane copy/move commands (`F5`, `F6`), and tab/split shortcuts (`Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Ctrl+\`).
   - Simplify `ui/file_browser_workspace.js` to a single-view per-window navigation and history engine while retaining legacy v1 split-workspace snapshot migration.
   - Replace split/tab creation controls with toolbar `New window`, folder context-menu `Open in new window`, and Command Palette `New Files window` (`shell.spawnWindow` with optional `launchParams.initialPath`).
   - Replace `start_split`, `session_split`, `session_left_path`, and `session_right_path` in `rulesets/config.nom` with a single `session_path` legacy fallback field.
2. **Adopt `STRAT-PLUGIN-024` cross-window drag and drop (`ui/file_browser_transfer_drag.js`):**
   - Start entry drags through `windowShell.startDrag` and register each mounted window as a drop target through `windowShell.registerDropTarget` (covering pane folder rows, pane body, breadcrumbs, sidebar places, `PINNED` drag-to-pin, and sidebar Trash; sidebar pin drag-reordering remains local via `context.ui.pointerDrag`).
   - Offer `stratomicon/vault-files` in Vault mode, `stratomicon/system-fs-entries` in Desktop System-FS mode, and dual `[stratomicon/system-fs-entries, stratomicon/vault-files]` offers when every dragged non-symlink Desktop entry resolves inside the active vault so drags interoperate bidirectionally with Stratomicon's Vault Workspace (`app-docs`).
   - Support Move default and `Ctrl`-drag Copy (`allowedEffects`), conflict dialogs, and Undo across sibling `stratomicon-files` windows and `app-docs`.
3. **Synchronize Vault index integrity during Desktop System-FS transfers (`ui/fs_adapter_vault_bridge.js`):**
   - Intercept Desktop System-FS moves/copies touching the active vault: route in-vault-to-in-vault file/folder operations through `context.files` (`moveVaultFile`, `copyVaultFile`, `moveFolder`) and vault-to-external moves through copy + `context.files.deleteVaultFile`/`deleteFolder` so Stratomicon's Vault document index, links, and `app-docs` sidebar remain synchronized without stale entries.
4. **Coordinate multi-window `context.state` (`version: 2`) and Command Palette ownership:**
   - Upgrade `ui/file_browser_workspace_state.js` to `version: 2` (`{ mode, defaultWindow, windows }`) synchronized across open sibling iframes via `${pluginId}:window-state*` and `${pluginId}:window-closed`, reconciling each window's directory and per-window `viewMode` independently while migrating legacy `version: 1` split snapshots on upgrade.
   - Forward Command Palette actions to the currently focused `stratomicon-files` window (`shell.getFocusedWindowId` + `${pluginId}:run-command`) and re-claim command ownership if a sibling window closes.

## Consequences

- Users open multiple independent `stratomicon-files` Tile Shell windows tiled side-by-side and drag files or folders directly between them or between `stratomicon-files` and Stratomicon's Vault Workspace (`app-docs`).
- Each Files window maintains its own directory, history, selection, and per-window view mode (`List`, `Grid`, `Columns`) persisted across restarts via `context.state`.
- Runtime package contains 38 pure vanilla ES-module/CSS/NOM files (adding `ui/file_browser_transfer_drag.js` and `ui/fs_adapter_vault_bridge.js`), remaining zero-WASM with zero build step.
