# ADR 0007: Adopt `STRAT-PLUGIN 0.5.0`, Per-Slot Entrypoints, Host Primitives, and Dev SDK

- **Status:** Accepted
- **Note:** `context.config` (`context.config.watch`) was finalized as `context.settings` (`context.settings.watch`) in `0.5.0`.
- **Date:** 2026-12-30
- **Scope:** `stratomicon-files` (`0.19.0`) migrating cleanly from `STRAT-PLUGIN 0.4.0` to `STRAT-PLUGIN 0.5.0` and adopting Stratomicon's Plugin Dev SDK and `strat-plugin` CLI

## Context

Stratomicon implemented `STRAT-PLUGIN 0.5.0` and the Plugin Dev SDK across its Tile App Shell, external `IframeSandbox` (`plugin-bridge/1`), and `strat-plugin` CLI. `STRAT-PLUGIN 0.5.0` removes `shell.registerWindowType`, introduces manifest-driven `shell.mountWindowSlot` and per-slot `ui_slot.entry`, promotes multi-window state, command/action routing, config watching, clipboard cut-state tracking, shortcut overlay guards, header RPC deduplication, context-menu budgeting, and thumbnail pooling into host primitives, and ships canonical TypeScript declarations (`sdk/types/stratomicon-plugin-sdk.d.ts`), `createPluginTestHost` / `loadPluginDescriptorFromDir` (`sdk/plugin-test-host/index.mjs`), and `strat-plugin check|pack|dev`.

## Decisions

1. **Clean cut to `STRAT-PLUGIN 0.5.0` with per-slot entrypoints:**
   - Bump `plugin.nom` to `plugin_spec 0.5.0` with zero `0.4.0` backward-compatibility shims.
   - Declare per-slot `entry "ui/entries/files_window_entry.js"` on `slot-window` (`files-browser`) and `entry "ui/entries/files_settings_entry.js"` on `slot-settings` (`files-settings`), keeping `ui/stratomicon-files.js` as the thin combined fallback `ui.entry` for in-process harnesses.
   - Switch window slot registration from removed `shell.registerWindowType` to manifest-driven `shell.mountWindowSlot("files-browser", ...)`.
2. **Replace plugin-side multi-window coordination gossip with host primitives:**
   - Replace plugin-level `context.state.registerProvider` + `${pluginId}:window-state*` / `${pluginId}:window-closed` gossip with per-window `windowShell.registerStateProvider` (`version: 2`, keeping legacy v2 multi-window migration and legacy `config.nom` `session_path` fallback; retired pre-`0.10.0` `v1` split-workspace migration).
   - Replace single-owner command/action leader election and `${pluginId}:run-command` forwarding in `ui/shell/file_browser_commands.js` with host-routed `shell.registerCommand` / `shell.registerAction` (`routing: "focused_window" | "spawn_or_focus"`, `windowTypeId: "stratomicon-files:files-browser"`).
   - Replace `${pluginId}:config-updated` fan-out and legacy `core:config:changed` fallbacks with `context.config.watch` and targeted diff-based refreshes (updating only sidebar places on `pinned_paths`/`hidden_places` changes, deferring external watches while local writes are in flight, and ignoring self-echoes).
   - Replace manual vault file/folder/index/resync/vault-lifecycle event wiring in `ui/shell/file_browser_shell_events.js` with `context.shell.watchVault`, keeping direct `shell.on` only for supplemental non-vault topics (`core:fs:changed`, `core:plugins:changed`, `core:folder:created`, `core:document:*`, `core:entity:*`).
   - Adopt `context.ui.dom.createDisposableScope` across entrypoints and shell/settings surfaces for deterministic reverse-order teardown, and `context.ui.dom.observeTileVisibility` on mounted Tile Window containers so hidden stacked Files tiles defer background reloads and trim caches automatically.
   - Reduce `PLUGIN_EVENT_TOPICS` to `FS_MUTATED` (`${pluginId}:fs-mutated`) only.
3. **Adopt host clipboard cut-state, shortcut guards, header deduplication, menu budgeting, and thumbnail pooling:**
   - Replace `${pluginId}:clipboard-cut` gossip with `cutKeys` on `shell.clipboard.write`, `shell.clipboard.getCutState()`, and `shell.clipboard.onCutStateChange()`, preserving local dimming for >256-byte cut paths in the originating window.
   - Delegate overlay and hidden-document guards in `ui/shell/file_browser_shortcuts.js` to `createShortcutManager({ guardOverlays: true, ignoreWhenHidden: true, isActive, isSuspended, shell })`.
   - Remove manual header metadata deduplication caches in `ui/shell/file_browser_shell_surfaces.js` in favor of host `windowShell.setTitle`/`setSubtitle`/`setHeaderBadge` deduplication (keeping once-per-mount `headerActionsBound` rollback).
   - Remove manual `budgetContextMenuItems` tree pruning in favor of host `shell.openContextMenu` auto-budgeting while retaining an explicit 8-item `Open with >` cap (`MAX_OPEN_WITH_MENU_APPS = 8`) plus `"More apps in Details..."` drawer jump.
   - Delegate thumbnail concurrency (`maxConcurrent: 4`), priority scheduling, singleflight deduplication, ref-counted LRU eviction, and `memory:trim` telemetry in `ui/ops/file_browser_thumbnails.js` to `context.thumbnails.createPool`.
4. **Adopt Stratomicon Plugin Dev SDK types, test host, and `strat-plugin` CLI:**
   - Replace hand-maintained `types/stratomicon-plugin.d.ts` with synced `types/stratomicon-plugin-sdk.d.ts` plus `types/stratomicon-files-local.d.ts` (for the 9 plugin-local ambient typedefs), verified by `scripts/check-rules.py` (`check_sdk_types_parity`).
   - Update `scripts/pack-plugin.sh` and `scripts/verify.sh` to auto-discover `strat-plugin` (`STRAT_PLUGIN_BIN`, `PATH`, or sibling Stratomicon build dir): `pack-plugin.sh` enforces the zero-WASM guard, delegates to `strat-plugin pack`, and keeps a deterministic `0.5.0` Python fallback (`MAX_PLUGIN_ASSET_BYTES = 4 MiB`, `MAX_ARCHIVE_FILE_BYTES = 32 MiB`, `MAX_ARCHIVE_UNCOMPRESSED_BYTES = 64 MiB`), while `verify.sh` runs unified `strat-plugin check .` (manifest, CSS/JS security, and test DOM-assertion hygiene) automatically when present.
   - Migrate `tests/shell_iframe_sandbox.test.mjs` to `loadPluginDescriptorFromDir` and `createPluginTestHost` from Stratomicon's Dev SDK (`STRATOMICON_SDK_DIR` / sibling `../stratomicon/sdk/plugin-test-host/index.mjs`).
5. **Documented intentional exclusions:**
   - **Keep `ui/views/file_browser_settings_view.js` instead of `context.ui.components.createConfigForm` / `config_section` `auto_form true`:** Schema-only forms auto-render every field including internal array fields (`pinned_paths`, `hidden_places`, `session_path`) and raw lowercase enum values, whereas Files needs curated controls, Sentence-case labels, live capability summary banners, host session-state guidance, a `Reset hidden places` action, and an `Open Files` launcher row.
   - **Keep `ui/domain/file_browser_virtualizer.js` instead of `context.ui.components.createVirtualGrid`:** `createVirtualGrid` owns its own scroll container and lacks an `onUnmount` hook required to coordinate `PaneThumbnailScope.unregisterSlot` and incremental virtual slice diffing (`ui/views/file_browser_pane_virtual_slice.js`) across both List and 2D Grid views.
   - **Skip `context.files.createMediaUrlPool` and `context.ui.dom.formatByteSize`:** Files delegates full-resolution media opens to `Settings -> File handling` rather than decoding full-res media in-window, and retains Folio's 1-decimal `formatFileSize` contract (`77.9 KB` / `120.0 KB`).
   - **Defer reusable `.github/workflows/plugin-verify.yml@<X.Y.Z>`:** Keep the cross-OS Linux + Windows `.github/workflows/ci.yml` (augmented with `STRATOMICON_SDK_DIR`) until Stratomicon publishes a tagged release containing `plugin-verify.yml`.

## Consequences

- Multi-window explorer code shrinks significantly with zero sibling event gossip outside `fs-mutated`, per-slot iframe startup loads strictly the modules needed by each slot, and `tests/shell_iframe_sandbox.test.mjs` validates the live `plugin.nom` and per-slot entrypoints directly against Stratomicon's official SDK test host.
- Packaging parity is verified across both `strat-plugin pack` and the portable Python fallback, while `scripts/check-rules.py` guards against SDK type drift and truncated declarations.
