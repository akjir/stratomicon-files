# Stratomicon Files Architecture

Architecture of `stratomicon-files` (`0.22.0`): vanilla ES-module UI (`ui/`), per-slot iframe entries, host-injected
7-namespace `context.ui`, dual-mode FS adapters, and `STRAT-PLUGIN 0.5.0` Tile App Shell.

## 1. Purpose and Desktop Scope

External (`origin external`) desktop multi-window file explorer for Windows and Linux modeled on Folio and Omafile:

- **Zero WASM & per-slot entries:** Inspectable `STRAT-PLUGIN 0.5.0` package (`RiskLevel::High`, `host_access`;
  [ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) to
  [ADR 0007](decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md)). Dedicated entries (`files_window_entry.js`,
  `files_settings_entry.js`) isolate iframes; `ui/stratomicon-files.js` is a dynamic fallback; `compress`,
  `batch_rename`, and the legacy fallback context menu load lazily via `import()`.
- **Multi-window Tile Shell & `local_path`:** Independent `window_mode multi`, `placement top` Tile Windows
  (`files-browser`) in `<iframe sandbox="allow-scripts">` (`plugin-bridge/1`), zero internal tabs or split.
  `link_handler lh-local-path` (`priority 100`) handles `launchParams.kind === "local_path"` and `"shell:open-link"`.
- **Cross-window DnD & unified clipboard:** `STRAT-PLUGIN-024` DnD (`file_browser_transfer_drag.js` + unified O(1)
  `elementFromPoint` `file_browser_transfer_hit_test.js`) and `STRAT-PLUGIN-025` Shell clipboard
  (`file_browser_clipboard.js`) across Files windows, `app-docs`, and OS file managers.
- **Folio surfaces, pooled thumbnails & state:** Left/Right drawers, virtualized List/Grid (>200 rows) reusing
  virtualizers and `IntersectionObserver` scopes, `context.thumbnails.createPool` + `context.previews`, Tier 4 host
  context menus (`shell.openContextMenu`), host-routed commands/actions, per-window `windowShell.registerStateProvider`
  (`version: 2`), `context.settings` (`settings.watch`), and `trimPluginMemory()` / `observeTileVisibility` trimming.
- **Dual-mode host I/O & Vault bridge:** Upgrades live to `context.systemFs` once `system_fs:read` is approved in
  **Settings -> Plugins**, syncs in-vault Desktop transfers via `fs_adapter_vault_bridge.js` (`context.files`), and
  falls back to Vault mode (`fs_adapter_vault.js`) before approval.

## 2. Host-Mediated Data and UI Flow

Module paths below are relative to `ui/`.

```mermaid
flowchart LR
    Shell["Tile Shell (plugin-bridge/1)"] -->|"files-browser"| WinEntry["entries/files_window_entry.js"]
    Shell -->|"files-settings"| SetEntry["entries/files_settings_entry.js"]
    Shell -.->|"fallback"| Entry["stratomicon-files.js"]
    WinEntry --> WinRt["shell/file_browser_window_runtime.js"]
    SetEntry --> SettingsSurf["shell/file_browser_settings_surface.js"]
    Entry -.->|"import()"| WinRt
    Entry -.->|"import()"| SettingsSurf
    SettingsSurf --> SettingsView["views/file_browser_settings_view.js"]
    SettingsSurf --> Caps["adapters/fs_adapter_capabilities.js"]
    SettingsSurf --> Config["domain/file_browser_config.js"]
    WinRt --> Events["shell/file_browser_shell_events.js"]
    WinRt --> Surfaces["shell/file_browser_shell_surfaces.js"]
    WinRt --> Ctrl["shell/file_browser_controller.js"]
    WinRt --> Inter["shell/file_browser_interactions.js"]
    WinRt --> Shortcuts["shell/file_browser_shortcuts.js"]
    WinRt --> Drag["shell/file_browser_transfer_drag.js"]
    WinRt -.->|"fallback"| CtxMenu["views/file_browser_context_menu.js"]
    Drag --> HitTest["shell/file_browser_transfer_hit_test.js"]
    Surfaces --> Commands["shell/file_browser_commands.js"]
    Surfaces --> Pane["views/file_browser_pane_view.js"]
    Surfaces --> Chrome["views/file_browser_chrome_view.js"]
    Surfaces --> Insp["views/file_browser_inspector_view.js"]
    Insp --> InspPrev["views/file_browser_inspector_preview.js"]
    Ctrl --> Nav["shell/file_browser_navigation.js"]
    Ctrl --> Actions["shell/file_browser_actions.js"]
    Ctrl --> Clip["ops/file_browser_clipboard.js"]
    Ctrl --> Links["ops/file_browser_links.js"]
    Ctrl --> Loader["ops/file_browser_loader.js"]
    Ctrl --> Ops["ops/file_browser_ops.js"]
    Ctrl --> Session["ops/file_browser_session.js"]
    Ctrl --> State["domain/file_browser_state.js"]
    Ctrl --> WState["shell/file_browser_workspace_state.js"]
    Ctrl --> Adapter["adapters/fs_adapter.js"]
    Loader --> InspLoad["ops/file_browser_inspector_loader.js"]
    Ops --> PrevModal["views/file_browser_preview_modal.js"]
    Ops --> OpsMut["ops/file_browser_ops_mutations.js"]
    OpsMut -.->|"import()"| BatchRen["ops/file_browser_batch_rename.js + modal"]
    OpsMut -.->|"import()"| CompDlg["views/file_browser_compress_dialog.js"]
    Actions --> MenuAct["shell/file_browser_menu_actions.js"]
    MenuAct --> MenuDisp["shell/file_browser_menu_dispatch.js"]
    MenuAct --> Menus["views/file_browser_menus.js"]
    Menus --> MenuPol["domain/file_browser_menu_policy.js"]
    Adapter --> Caps
    Adapter --> SysFs["adapters/fs_adapter_system_codec.js -> systemFs"]
    Adapter --> Bridge["adapters/fs_adapter_vault_bridge.js -> files"]
    Adapter --> VaultFs["adapters/fs_adapter_vault.js + ops + projection"]
    Pane --> Content["views/file_browser_pane_content.js"]
    Content --> Items["views/file_browser_pane_items.js"]
    Content --> Slice["views/file_browser_pane_virtual_slice.js"]
    Content --> Virt["domain/file_browser_virtualizer.js"]
    Content --> Thumbs["ops/file_browser_thumbnails.js"]
    Thumbs --> Bind["views/file_browser_thumbnail_bindings.js"]
    Thumbs --> TPol["domain/file_browser_thumbnail_policy.js"]
    Thumbs --> PCache["ops/file_browser_preview_cache.js"]
```

Shared 7-namespace UI kit and `.skit-*` CSS come from host `context.ui`; see
[Host API Reference (Sec 5)](specs/stratomicon-host-api-extensions.md).

## 3. Layer Responsibilities and DAG Enforcement

`scripts/check-rules.py` enforces `0` ES-module cycles across `ui/`, 100% DOM-free purity in `ui/domain/` (no upward
imports), and `files_settings_entry.js` isolation. See [Codebase Map](codebase-map.md).

| Layer | Direction | Responsibility |
| :--- | :--- | :--- |
| `ui/entries/` + root | Top entry | Per-slot `files-browser`/`files-settings` entries, fallback `stratomicon-files.js`, `.sf-*` CSS. |
| `ui/shell/` | Coordinates below | Window runtime, drawers, events, commands, shortcuts, interactions, DnD/hit-test, menus, state, Settings. |
| `ui/ops/` | Uses `views`, `adapters`, `domain` | Mutations, transfers, jobs, clipboard, links, session, dir/inspector loaders, thumbnails/previews. |
| `ui/views/` | Uses `domain` (+ thumbs) | Safe-DOM renderers: pane, items, virtual slice, chrome, inspector, preview modal, Settings, menus, dialogs. |
| `ui/adapters/` | Uses `domain` only | Host-mediated FS: `context.systemFs`, Vault fallback, System-FS <-> Vault bridge, capability probes. |
| `ui/domain/` | Leaf (no upward imports) | Pure DOM-free logic: path security, sort/search, config, workspace history, state, policies, codecs, math. |

## 4. Packaging Parity

Runtime files sit at repo root (`plugin.nom`, `rulesets/config.nom`, `ui/`; SSOT list: `EXPECTED_RUNTIME_FILES` in
`tests/package_parity.test.mjs`, zero `ui/kit/`). `./scripts/pack-plugin.sh` prefers `strat-plugin pack` (Python
fallback) to build `dist/plugins/stratomicon-files-0.22.0.nomp` without dev trees.

- **Bounds:** `.nomp <= 32 MiB`, `<= 512` entries, `plugin.nom <= 256 KiB`, asset `<= 4 MiB`, uncompressed `<= 64 MiB`,
  ZIP `Stored`/`Deflate` only, zero symlinks, zero case-folded duplicates.
- **Parity:** Unpacked dir, `strat-plugin pack`, and Python fallback yield identical `stratomicon-plugin-sha256-v1`.

## 5. Open Design Boundaries

None. All deferred design boundaries are resolved in
[ADR 0001](decisions/0001-desktop-explorer-and-host-boundaries.md) through
[ADR 0007](decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md).
