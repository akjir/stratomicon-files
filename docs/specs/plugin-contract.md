# Stratomicon Files Plugin Contract (v0.22.0)

This specification defines the `0.22.0` manifest, config ruleset, path security rules, dual-mode FS adapter, and Tile
App Shell UI contract of `stratomicon-files`. Host APIs live in
[Stratomicon Host API and Shell Extensions](stratomicon-host-api-extensions.md).

## 1. Manifest Contract (`plugin.nom`)

| Property | Normative Requirement |
| :--- | :--- |
| Framing & identity | `NOM 1.0.0`, `plugin_spec 0.5.0`, `id stratomicon-files`, `name "Files"`, `version 0.22.0`, `origin external`. |
| Forbidden items | MUST NOT declare `required true`, `ribbon_bottom`, `log:read`, `log:manage`, `wasm`, `wasm:execute`, `config:*`, `tier_policy`. |
| Trust & zero WASM | Zero WASM (`RiskLevel::High`, `host_access` from desktop grants; hash-pinned in **Settings -> Plugins**). |
| Permissions | `clipboard:read`, `clipboard:write`, `file:read`, `file:write`, `settings:read`, `settings:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`. |
| UI entries & CSS | Fallback `ui/stratomicon-files.js`, CSS `ui/stratomicon-files.css` (no `ui.tag_name`); per-slot `ui/entries/files_window_entry.js` & `files_settings_entry.js`. Rejects cleanly if 7-namespace `context.ui` is incomplete. |
| Slot `files-browser` | `region window`, `icon folder`, `window_mode multi`, `placement top`, `min_width 360`, `min_height 260`, `default false`, `order 35`, `entry "ui/entries/files_window_entry.js"`. |
| Slot `files-settings` | `region settings`, `order 40`, `entry "ui/entries/files_settings_entry.js"`. |
| Link handler | `link_handler lh-local-path` (`targets local_path`, `window_slot files-browser`, `priority 100`). |
| Config binding | `ruleset_file` `rulesets/config.nom`, `config_section` `section config` with `storage_bucket device`. |

## 2. Configuration Schema (`rulesets/config.nom`)

Independent `STRAT-RULESET 0.5.0` schema version `0.1.0` (bumped only on schema edits). `stratomicon-files::config`
(`applies_to config`, `unknown_fields reject`) defines:

| Field | Type | Allowed Values / Bounds | Default | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `sort_by` | `enum` | `name`, `kind`, `newest`, `oldest`, `size` | `name` | Active directory sort field. |
| `sort_direction` | `enum` | `asc`, `desc` | `asc` | Active directory sort direction. |
| `folders_first` | `bool` | `true`, `false` | `true` | Place folders before files. |
| `view_mode` | `enum` | `list`, `grid` | `list` | Default display mode for new windows. |
| `show_hidden` | `bool` | `true`, `false` | `false` | Include dot-prefixed entries. |
| `restore_session` | `bool` | `true`, `false` | `false` | Legacy fallback when host state is absent. |
| `session_path` | `string` | `1..=512` chars | *(omitted)* | Legacy fallback directory path. |
| `pinned_paths` | `string` (`rest`) | `1..=64` items, `1..=512` chars | *(omitted)* | User-pinned sidebar folders. |
| `hidden_places` | `string` (`rest`) | `1..=64` items, `1..=512` chars | *(omitted)* | Hidden sidebar places. |

## 3. Path and URI Security (`ui/domain/file_browser_path_security.js`)

All paths and link targets MUST pass strict validation before navigation or any host RPC:

- **Single segments (`isSafeSingleSegment`):** Non-empty UTF-8 `<= 256` B; rejects `/`, `\`, `:`, `%2F`, `%5C`,
  leading/trailing whitespace, `.`/`..`, `.stratomicon`, Windows reserved device names, and control/BiDi scalars.
- **Vault paths (`isSafeVaultRelativePath`):** `/` only, `<= 256` B, `<= 32` segments; rejects leading/trailing `/`,
  `.`/`..`, `.stratomicon` root, and NUL/C0/DEL/C1/BiDi scalars.
- **System paths (`isSafeSystemPath`):** POSIX (`/`, `~`, `~/...`, `~\...`) or Windows drive (`C:\...`, `C:/...`),
  `<= 4096` B; rejects `.`/`..` and NUL/C0/DEL/C1/BiDi scalars; `expandHomeShorthand` expands leading `~`.
- **Local links (`normalizeFileUriToLocalPath`, `normalizeLocalPathLinkTarget`):** Accepts lowercase `file:///...`
  (fatal UTF-8 percent-decode, strips leading `/` on Windows drives), POSIX/Windows paths, and `~` (`<= 4096` B);
  rejects spaces, `%00`/NUL, bad `%XX`, bare `file:///C:`, `file://host/...`, UNC/double separators, raw/encoded
  `.`/`..`, lone surrogates, Windows ADS `:`, `~` resets, and control/BiDi scalars.

## 4. Tile App Shell Surfaces and Behavior

### 4.1 Isolated Slot Lifecycle & Window Shell (`files-browser`, `files-settings`)

- `files-browser` boots `ui/entries/files_window_entry.js` (`shell.mountWindowSlot`); `files-settings` boots
  `ui/entries/files_settings_entry.js` (`shell.registerSettingsSection`). `ui/stratomicon-files.js` is a dynamic
  fallback. `files-settings` NEVER touches window state or explorer modules.
- **Multi-window model:** Single view per window; zero internal tabs or split (`file_browser_workspace.js`). Spawn
  siblings via toolbar **New window**, **Open in new window** (`launchParams.initialPath`), or Command Palette.
- **Header & commands:** `setTitle` tracks active folder/view name; `setSubtitle` shows parent-qualified path when
  distinct; `setHeaderBadge` & once-per-mount `setHeaderActions` (with rejection rollback) rely on host deduplication.
- **Host-routed registrations:** `shell.registerCommand` (`new-window` `spawn_or_focus`; `new-folder`, `new-file`,
  `cycle-view-mode`, `toggle-hidden`, `open-shortcuts` `focused_window`; `stratomicon-files:files-browser`) and
  `registerAction` `open-in-files` (`Open in Files`, `spawn_or_focus`, `vault-file`/`vault-folder`/`nom-entity`).
- **Settings card (`files-settings`):** `"This device"` badge (`data-settings-scope-badge="device"`), device-bucket
  `context.settings` + `settings.watch`, capability probes, host session guidance, `Open Files` (`spawnWindow` before
  `closeSettings()`).

### 4.2 Navigation, Views, Virtualization, and Drawers

- **Navigation chrome:** Breadcrumb/address bar (`Ctrl+L`, `Tab`/`Shift+Tab` completion, `Escape` cancel), Back
  (`Ctrl+[`), Forward (`Ctrl+]`), Up (`Backspace`), inline search (`/` with `ext:jpg,png`, cancelable `jobId`, local
  filter in `Recents`/`Trash`), truncation banner (`truncated: true`), and Trash banner (`Empty Trash`).
- **Views & virtualization:** Isolated per-window `list` (sticky clickable `Name`/`Size`/`Modified` headers, `>` tree
  chevrons, static `sm` thumbs) and `grid` (`md` animated thumbs, `ANIM` badge, `!` error badge, SVG fallback).
  Virtualization (>200 rows) reuses virtualizers & `PaneThumbnailScope` on same-mode refreshes (`rAF`-coalesced).
- **Sorting, search & flags:** Natural alphanumeric sort (`Intl.Collator` `numeric: true`) synced across headers and
  Sort popover; search/`Recents` show relative subpaths, `<mark>` highlights, and `Open containing folder`; entries
  indicate `hidden`, `symlink`, `executable`, and `readonly`.
- **Left drawer (`files-places`, `default: true`):** Grouped `HOME`, `PINNED` (drag-to-pin, reorder, `Unpin`),
  `DEVICES`, and `VIEWS` (`Recents`, `Trash`) above sticky `.sf-left-footer` (`?`, view toggle, Sort popover).
- **Right drawer (`files-inspector`, `default: true`):** Mirrored selection with `lg` thumbnail stage, Tier B preview,
  metadata (`Created`, `Modified`, `Permissions`, `Symlink target`, `Location`, `Opens with`), and live open button.
- **Progress & status bars:** `.sf-operation-bar` reveals after `180` ms with indeterminate progress (`"warn"` while
  cancelling) and `Cancel` (`Escape`/dispose/vault switch cancel cooperatively while keeping active Cut clipboards).
  `.sf-status-bar` shows mode, item/byte counts, feedback, and `Undo`, paired with `shell.notify`.

### 4.3 `local_path` Link Handler (`lh-local-path`)

- Handles `launchParams.kind === "local_path"` on spawn and host-only `"shell:open-link"` on existing windows
  (`windowId`-scoped, spawn-echo dedup, pre-init coalescing, monotonic epoch guards on `statPath`).
- Directories open directly; files are reveal-only (open parent, select/focus/scroll without executing; hidden files
  with `showHidden` off show an info hint without changing `show_hidden`).
- In Vault mode, in-vault absolute paths map to vault targets; out-of-vault or `~` fail closed with a warning pointing
  to **Settings -> Plugins**.

### 4.4 Central Thumbnails (`context.thumbnails.createPool`) & Tier B Previews

| Surface | Size | `preserveAnimation` | Error Handling |
| :--- | :--- | :--- | :--- |
| List rows | `sm` (`64px`) | `false` | Diagnostic tooltip/badge + SVG placeholder |
| Grid cards | `md` (`256px`) | `true` (`ANIM` badge) | Diagnostic `!` badge + SVG placeholder |
| Right Inspector | `lg` (`512px`) | `true` | Error caption + `Retry` button |
| `Space` Quick Preview | `xl` (`1024px`) | `true` | Error caption + `Retry` button |

- Eligible: non-dir, non-symlink, non-Trash supported media/docs/fonts/3D (excluding `.ts`); `.nom` entities with
  `coverRelativePath` show vault covers in Inspector/Quick Preview.
- Host `createPool` handles `maxConcurrent: 4`, priority queue, singleflight dedup, ref-counted LRU (`96`), and
  `memory:trim`; plugin handles path/URL guards, revision cache-bust tokens, `IntersectionObserver`, zero raw fallback.
- Tier B `context.previews.inspect` (`64`-entry LRU) updates chips (deduping `size`/`extension`), `<pre>` excerpts,
  and `<ul>` sample lists without resetting `<select data-sf-opens-with>` focus.

### 4.5 Per-Window State (`windowShell.registerStateProvider`)

- Registers independent `version: 2` state (`{ mode, window }`) per window, stripping search/tree expansion and
  compacting below `56,000` UTF-8 B (`< 64 KiB` quota).
- Restores directories asynchronously in batches, preserves Vault root `""`, `Recents`/`Trash`, and per-window
  `viewMode`, migrates legacy v1/v2 snapshots, and returns `false` on mismatch or missing target.
- Registers `onCaptureCloseState` / `restoredState` for window Undo; falls back to legacy `restore_session` /
  `session_path` (`250` ms debounce) when `registerStateProvider` is absent.

### 4.6 Selection, File Handling, Clipboard (`025`), DnD (`024`), Mutations, and Shortcuts

- **Selection & open:** In-place click sync, empty-space clear, `Shift`/`Ctrl`/marquee multi-select, 2D Grid stepping,
  `PageUp`/`PageDown`, type-ahead jump, and double-click open. Default opens (`appId === null`) honor
  **Settings -> File handling** (`shell.openSystemFile` -> `openVaultFile` -> `openWithApp(path, null)`) with bounded
  `siblings`, skipping File handling for symlinks and dot-segments. Trash entries open Quick Preview.
- **Focus restoration:** Returning to parent/ancestor focuses departed child; Back/Forward restore per-entry focus;
  collapsing an expanded tree focuses that folder when a descendant was selected.
- **Unified clipboard (`025`):** `Ctrl+C`/`X`/`V` use `context.shell.clipboard` + `registerClipboardTarget`. Desktop
  writes `stratomicon/system-fs-entries` (host mirrors to OS file clipboard), dual `stratomicon/vault-files` for
  regular in-vault entries, and `text/plain`; Vault writes `vault-files`, `nom-entities`, and `text/plain`.
- **Cut dimming & fail-closed permissions:** Host `cutKeys` (`<= 256` keys, `<= 256` B each) + `onCutStateChange()`
  dim sibling items (preserving >256 B local cuts in origin), clearing on `clipboard:changed`/`consumed`/`cut-changed`
  or vault switch. Denied `clipboard:*` fails closed with a **Settings -> Plugins** notice. `Duplicate` (`Ctrl+Shift+D`)
  is removed; same-folder paste auto-renames (`Keep both`).
- **Cross-window DnD (`024`):** `startDrag` + `registerDropTarget` across folders, breadcrumbs, sidebar (`PINNED`,
  `HOME`, `Trash`), sibling Files windows, and `app-docs` (dual offers for in-vault Desktop entries; Move default,
  `Ctrl`-Copy). Sidebar pin reordering stays local on `pointerDrag`.
- **Conflicts, Vault bridge, Compress & Batch rename:** Transfers & external drops probe `conflictPolicy: "fail"` and
  prompt `Replace`/`Skip`/default `Keep both` + `Apply to remaining N items`. In-vault Desktop transfers sync via
  `fs_adapter_vault_bridge.js`. Compress supports `.zip`/`.tar.gz` with collision checks and `jobId`. `F2` supports
  single & batch rename (`<= 2000` entries, `Pattern`/`Prefix / suffix`/`Find & replace`, cycle-safe rollback, Undo).
- **Shortcuts:** Leave `Alt+ArrowLeft/Right`, `Alt+D`, `Ctrl+T/W/Tab/Shift+Tab/\`, `Ctrl+3`, `Ctrl+Shift+D`, `F5`,
  `F6` unbound. Bind `Alt+Home`, `Ctrl+L`, `Ctrl+[/]`, `Shift+ArrowLeft/Right`, `Ctrl+1/2`, `Ctrl+H/P/R/C/X/V`, `F2`,
  `F7`/`Ctrl+Shift+N`, `Ctrl+Alt+N`, `Ctrl+Shift+Enter/C`, `F8`/`Delete`, `Shift+Delete`, `Ctrl+Z/Shift+Z`, `Space`,
  `Shift+F10`/`ContextMenu`, `?`, `/`.

### 4.7 Host Context Menus (`023`), Safety, Motion, and Teardown

- Delegates menus to Tier 4 host `shell.openContextMenu` (radial pie, marking mode, `Shift+Right-Click` classic,
  `vault-file`/`vault-folder` <= 128 chars or `stratomicon-files:*`, host auto-budgeting, 8-app `Open with >` cap
  overflowing to `"More apps in Details..."`). Lazy `file_browser_context_menu.js` (`z-index <= 1200`) loads only when
  `openContextMenu` is absent or fails with `transport_unavailable`/`unknown_method` (never `permission_denied`).
- Suspends shortcuts via `createShortcutManager({ guardOverlays: true, ignoreWhenHidden: true, ... })` and guards
  type-ahead/context menus while hidden or when any overlay/menu is open.
- Safe DOM only; single fixed interface scale (zero `data-density`); reduced motion via `html[data-motion="reduce"]`
  and `prefers-reduced-motion`.
- `activate` returns `{ dispose, trimMemory }`; entrypoints export `trimPluginMemory()`. Hidden windows trim after
  `30` s (`visibilitychange` + `observeTileVisibility`), restore only connected visible containers
  (`restoreTrimmed({ requireVisible: true })`), and share idempotent `createDisposableScope` teardown.
