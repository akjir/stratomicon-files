# ADR 0002: Adopt STRAT-PLUGIN 0.3.0 and Desktop System-FS Host Permissions

- **Status:** Accepted
- **Superseded in part by:** [ADR 0004](0004-adopt-tile-shell-040-and-iframe-sandbox.md), [ADR 0007](0007-adopt-strat-plugin-050-and-dev-sdk.md)
- **Date:** 2026-12-06
- **Scope:** `stratomicon-files` (`0.1.0`) and Stratomicon desktop host (`STRAT-PLUGIN 0.3.0`)

## Context

Stratomicon landed `STRAT-PLUGIN 0.3.0` (`stratomicon` commit `0076eb2`), adding desktop `context.systemFs` IPC commands (`system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`), hash-pinned per-plugin host permission approval in Settings -> Plugins, Vault `0.3.0` file/folder mutations (`context.files` + `core:entity:*` / `core:folder:deleted`), and App Shell extensions (context-menu submenus, `shell.showConfirm`/`showPrompt`/`showDialog`/`showPopover`, expanded icons, and `onExternalFileDrop`).

Under `STRAT-PLUGIN 0.3.0`, Stratomicon strictly rejects `plugin_spec 0.2.0` manifests with `PluginError::UnsupportedPluginSpec`. Retaining `0.2.0` prevented `stratomicon-files` from loading at all and prevented opting into desktop System-FS access.

## Decisions

1. **Upgrade manifest to `STRAT-PLUGIN 0.3.0` with full desktop host permissions:**
   - Update `plugin.nom` and `scripts/pack-plugin.sh` to `plugin_spec 0.3.0`.
   - Keep `version 0.1.0` pinned across `plugin.nom` and `rulesets/config.nom`.
   - Declare `system_fs:read`, `system_fs:write`, `system_fs:trash`, and `os:launch` alongside `config:read`, `config:write`, `file:read`, and `file:write` (still zero WASM).
   - Accept the resulting `RiskLevel::High` (`host_access`, `"High (Host access)"`) classification in Stratomicon Settings -> Plugins, where each desktop permission requires explicit user approval pinned to `packageSha256`.
2. **Preserve progressive activation and partial-permission degradation:**
   - Before desktop permissions are approved, Stratomicon omits unapproved `context.systemFs` methods and `stratomicon-files` operates in Vault mode (`ui/fs_adapter_vault.js`) with Settings guidance pointing to **Settings -> Plugins**.
   - When the user approves any subset of desktop permissions, Stratomicon live-reloads the plugin (`hostPermissionsKey` reconciliation); `ui/fs_adapter.js` activates System-FS mode as soon as `listDirectory` is present and gates write, Trash, and launch controls individually from `getCapabilities()`.
3. **Host boundary refinements:**
   - Disable `canReveal` in System-FS mode because `transport.revealFileInExplorer` accepts vault-relative paths only and `stratomicon-files` acts as the desktop explorer itself.
   - Treat `copyEntries`/`moveEntries` `SystemFsBatchOutcome[]` arrays as authoritative for per-item status reporting and Undo history (skipping failed or conflicted entries from Undo).
   - Keep Trash entries read-only except `Restore` and `Empty Trash` (never launching `.trashinfo` or opaque Recycle Bin IDs via `openWithApp` or passing them to `deletePermanently`).
   - Fix Stratomicon's Linux `list_open_with_apps` MIME lookup (`launch_ops.rs`) to strip `; charset=...` parameters, map common desktop file extensions, and fall back to `text/plain` for text-like types so `Open with` menus populate on Linux.

## Consequences

- `stratomicon-files` loads cleanly on Stratomicon `0.3.0` and functions as a complete Windows/Linux dual-pane desktop file explorer after host permission approval, while still working in Vault mode before approval.
- Open design boundary #2 from `AGENTS.md` (adoption of `system_fs:*` and `os:launch` in `plugin.nom`) is resolved. Real file content previews and Shell Region 7 (`bottom_panel`) remain deferred.
