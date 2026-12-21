# Stratomicon Files Plugin Contract (v0.1.0)

This specification defines the `0.1.0` manifest, configuration ruleset, path validation rules, dual-mode filesystem adapter contract, and App Shell UI behavior of `stratomicon-files`. Upstream host contracts live in Stratomicon's `STRAT-PLUGIN 0.3.0`, `STRAT-RULESET 0.5.0`, `STRAT-CONFIG 0.8.0`, `STRAT-UI 0.1.0-draft`, `STRAT-UIKIT 0.1.0-draft`, and `UI Framework 0.2.0-draft`; desktop host capabilities live in [`docs/specs/stratomicon-host-api-extensions.md`](stratomicon-host-api-extensions.md).

## 1. Manifest Contract (`plugin.nom`)

- Base framing: `NOM 1.0.0`, root entity `plugin`, `plugin_spec 0.3.0`.
- Identity and provenance: `id stratomicon-files`, `name "Stratomicon files"`, `version 0.1.0`, `origin external`.
- Forbidden Core-only declarations: MUST NOT declare `required true`, `ribbon_bottom`, `log:read`, or `log:manage`.
- Zero WASM: Omits any `wasm` block and `wasm:execute` permission (`RiskLevel::High`, `host_access`, `"High (Host access)"` because of desktop host permissions; each desktop permission requires explicit hash-pinned approval in Stratomicon Settings -> Plugins).
- Permissions: `config:read`, `config:write`, `file:read`, `file:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`.
- UI entry: `ui/stratomicon-files.js` with scoped stylesheet `ui/stratomicon-files.css` (omits `ui.tag_name`). Requires Stratomicon's host-injected 8-namespace `context.ui` (`stratomicon-ui` v`1.0.0`, `components`/`dom`/`overlays`/`pointerDrag`/`selection`/`shortcuts`/`splitWorkspace`/`theme`, backed by `frontend/stratomicon-ui/` and `stratomicon-ui.css`); `activate(context)` rejects cleanly if `context.ui` is missing or incomplete.
- Declared UI slots:
  - `files-ribbon` (`ribbon`, icon `folder`, order `35`)
  - `files-browser` (`viewport`, `tabs true`, `default false`, order `35`)
  - `files-places` (`left_panel`, icon `folder`, `default true`, order `10`)
  - `files-left-footer` (`left_panel_footer`, order `10`)
  - `files-inspector` (`right_panel`, icon `file-text`, `default true`, order `10`)
  - `files-status` (`status_bar`, `align right`, order `40`)
  - `files-settings` (`settings`, order `40`)
- Declarative config ruleset: `ruleset_file` targeting `rulesets/config.nom`, `config_section` declaring `section config` with `tier_policy portable`.

## 2. Configuration Schema (`rulesets/config.nom`)

`stratomicon-files_config` (applying to `config` with `unknown_fields reject`) defines:

| Field | Type | Allowed Values / Bounds | Default | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `sort_by` | `enum` | `name`, `kind`, `newest`, `oldest`, `size` | `name` | Active directory sort field. |
| `sort_direction` | `enum` | `asc`, `desc` | `asc` | Active directory sort direction. |
| `folders_first` | `bool` | `true`, `false` | `true` | Place folders before files in sorted views. |
| `view_mode` | `enum` | `list`, `grid`, `columns` | `list` | Default per-pane display mode. |
| `show_hidden` | `bool` | `true`, `false` | `false` | Include dot-prefixed entries in listings. |
| `start_split` | `bool` | `true`, `false` | `false` | Automatically open the vertical dual-pane split on entry. |
| `restore_session` | `bool` | `true`, `false` | `false` | Legacy fallback toggle for hosts without `context.state`; ignored when host-managed workspace state is active. |
| `session_split` | `bool` | `true`, `false` | `false` | Legacy fallback persisted vertical split state when `context.state` is unavailable. |
| `session_left_path` | `string` | `1..=512` chars | *(omitted)* | Legacy fallback left-pane directory path when `context.state` is unavailable. |
| `session_right_path` | `string` | `1..=512` chars | *(omitted)* | Legacy fallback right-pane directory path when `context.state` is unavailable. |
| `pinned_paths` | `string` (`rest`) | `1..=64` strings, `1..=512` chars | *(omitted)* | User-pinned sidebar folder paths. |
| `hidden_places` | `string` (`rest`) | `1..=64` strings, `1..=512` chars | *(omitted)* | Sidebar places hidden by the user. |

## 3. Path Validation Rules

`ui/file_browser_paths.js` enforces strict input validation prior to any navigation or host mutation:

- **Single segments (`isSafeSingleSegment`):** Non-empty UTF-8 `<= 256` bytes, no `/`, `\`, `:`, `%2F`, `%5C`, leading/trailing whitespace, `.` or `..`, `.stratomicon`, or control/BiDi scalars.
- **Vault-relative paths (`isSafeVaultRelativePath`):** Forward slashes `/` only, `<= 256` bytes, `<= 32` segments, no leading/trailing `/`, no traversal segments, no `.stratomicon` root segment, no NUL/C0/DEL/C1/BiDi scalars.
- **Desktop System-FS paths (`isSafeSystemPath`):** Absolute POSIX (`/`, `~`, `~/...`, `~\...`) or Windows drive (`C:\...`, `C:/...`) paths `<= 4096` bytes, rejecting `.`/`..` segments and NUL/C0/DEL/C1/BiDi scalars; `expandHomeShorthand` expands leading `~` against the host home path prior to navigation.

## 4. App Shell UI Surfaces and Behavior

- **Splittable Tabbed Viewport (`stratomicon-files:files-browser`):**
  - Registers `{ tabs: true, splittable: true, default: false, mount({ container, paneId }), onFocusPane(paneId), onExternalFileDrop(payload) }`.
  - Publishes pane-aware `ShellTabsState` (`panes: { left, right }`) supporting tab creation, switching, closing, context menus, within-pane reorder, cross-pane moves, and dropping onto the right half of an unsplit viewport to open a vertical split.
  - Each pane renders its own path breadcrumb / editable address bar (`Ctrl+L`, `Alt+D`, `Tab`/`Shift+Tab` directory path completion with longest-common-prefix expansion and candidate cycling, `Escape` cancels cleanly) directly below the Shell tabs, Back/Forward/Up/Search/New folder/Split buttons, collapsible inline search (`/` with `ext:jpg,png` and cancelable `jobId`, plus local filtering in `Recents` and `Trash`), truncated-listing notice (`truncated: true`), Trash banner (`Empty Trash`), and three view modes (`list` with sticky clickable `Name`, `Size`, and `Modified` sort column headers plus expandable `>` tree chevrons, `grid` with SVG placeholder cards, `columns` with compact list + Details & SVG placeholder).
  - Applies natural alphanumeric sorting (`Intl.Collator` with `numeric: true`) and directional sort toggles (`asc`/`desc`) synchronized across List column headers and the Sort popover.
  - Enables windowed virtualization (>200 entries) across `list`, `grid`, and `columns` views with top/bottom spacers, animation-frame-coalesced scroll/resize updates, and viewport-aware cursor scroll targeting.
  - Search results and `Recents` display concise relative parent subpaths, wrap matched text spans in safe-DOM `<mark>` elements, and expose `Open containing folder` in the entry context menu. Entries surface state indicators and badges for `hidden` (muted row/card styling), `symlink`, `executable`, and `readonly` flags.
  - **Per-vault host workspace session state (`context.state`):** When Stratomicon provides `context.state` (`STRAT-PLUGIN-020`) and `context.ui.splitWorkspace.{serializeSplitWorkspace,hydrateSplitWorkspace}`, the plugin registers a `version: 1` state provider (`ui/file_browser_workspace_state.js`) storing `{ mode, splitRatio, workspace }` (all open tabs, active tabs, bounded tab history, vertical split state, focused pane, clamped split divider ratio `[0.2, 0.8]`, and per-tab `viewMode`, stripping transient search and tree-expansion state and progressively compacting below `56,000` UTF-8 bytes so payloads stay within Stratomicon's `64 KiB` external-plugin quota). Restoration verifies directories asynchronously in deduplicated bounded batches, preserves Vault root `""` and capability-gated `Recents`/`Trash` views, collapses empty split panes (promoting a surviving right pane), returns `false` on version/mode mismatch or zero surviving tabs so Stratomicon resets and clears stale state, and suppresses `config.nom` session writes while replacing the Settings `Restore last session` toggle with a live status note updated on `session-state:changed`. On hosts without `context.state`, the legacy `restore_session` `config.nom` fallback remains active (`250` ms debounce).
  - Returning to `stratomicon-files:files-browser` after visiting another Stratomicon viewport restores an open vertical split alongside its saved `splitRatio` (`setViewportSplit(true, { focusPane, ratio })`), tracks `viewport:split-ratio-changed`, filters unrelated `core:config:changed` scopes, ignores duplicate same-vault `vault:opened` deliveries, and on leaving closes active plugin popovers, modals, and pointer drags and resets type-ahead state.
- **Left Panel and Footer (`files-places`, `files-left-footer`):**
  - Renders grouped sections `HOME` (user places), `PINNED` (pinned folders supporting drag-to-pin folder drops onto the `PINNED` zone and drag-reordering pinned entries, plus `Unpin`), `DEVICES` (OS drives/mounts when present, never exposing destructive folder menus), and `VIEWS` (`Recents`, `Trash` with drag-to-Trash support). User directory places support `Hide`/`Unpin`, `Rename...`, `Trash`, and folder drop targets.
  - Footer renders `?` (Keyboard shortcuts modal), View mode cycle button (`List` -> `Grid` -> `Columns`), and Sort popover toggle trigger (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Direction: Ascending`/`Descending`, and `Folders first`).
- **Right Panel (`files-inspector`):**
  - Mirrors the focused pane's selection with the shared SVG placeholder preview, metadata table (`Created`, `Modified`, `Permissions`, `Symlink target`, `Location`, `Opens with`), and primary open action whose label and launch target update live when the `Opens with` selector changes (disabled when file launch is unavailable or on Trash entries).
- **Status Bar (`files-status`):**
  - Displays the active filesystem mode (`OS` or `Vault`), total item count in the focused pane, and when entries are selected, the selected item count alongside selected file byte totals (`formatFileSize`).
- **Selection, Copy/Move Conflict Resolution, Drag-and-Drop, and Shortcuts:**
  - Supports single click (updating entry selection classes and Inspector state in place without replacing entry DOM nodes), clicking empty pane space to clear selection, double-click (navigating into folders identically to `Open folder`, launching files in the OS default system viewer via `openWithApp(path, null)` or Vault `openFileExternally`, and opening Quick Preview for Trash entries), `Shift+Click` / `Shift+Arrow` range, `Ctrl+Click` / `Ctrl+Space` toggle, `Ctrl+Arrow` cursor move without selection change, `Ctrl+A`, 2D Grid vertical `ArrowUp`/`ArrowDown` and horizontal `ArrowLeft`/`ArrowRight` stepping, viewport-scaled `PageUp`/`PageDown` (and `Shift+PageUp`/`Shift+PageDown`), incremental printable-key type-ahead filename jump, and empty-space marquee rectangle selection.
  - Returning to a parent or ancestor directory (`ArrowLeft`, `Backspace`, Up button, `Alt+ArrowLeft`, Back button, or ancestor breadcrumb) selects and focuses the departed child folder (and scrolls it into view) so subsequent `ArrowDown`/`ArrowUp` movement continues from that folder; history Back/Forward and tab switches restore remembered per-entry focus paths when not leaving a child folder, and collapsing an expanded inline tree folder focuses that folder when a descendant was selected.
  - Cross-directory copy, move, paste, Norton Commander `F5`/`F6`, pointer drag-and-drop, and external OS file drops (`onExternalFileDrop`) probe conflicts with `conflictPolicy: "fail"` and open a Folio-aligned conflict dialog (`"<name>" already exists in <folder>.`) with `Replace`, `Skip`, and default-focused `Keep both` (plus an `Apply to remaining N items` checkbox for multi-item batches). When desktop `canTrash` is available, `Replace` moves the existing file or folder to OS Trash before transferring (`Replacing moves the one there now to the trash.`); otherwise `Replace` permanently overwrites when supported (`Replacing permanently overwrites the existing item.`). Same-parent copy creates a non-colliding copy (`conflictPolicy: "rename"`), self/descendant folder drops are rejected, and Cut clipboard items remain queued when a paste is skipped or cancelled.
  - Pointer drag-and-drop moves items by default and copies when `Ctrl` is held across same-pane folders, opposite split pane, breadcrumbs, sidebar places, `PINNED` drop zone (drag-to-pin folders), pinned sidebar items (drag-reorder), and Trash (disabled on Trash entries and read-only views).
  - Keyboard shortcuts include Folio bindings and Norton Commander dual-pane commands (`Tab`/`Shift+Tab` switch pane in split mode, `Ctrl+Tab`/`Ctrl+Shift+Tab` next/previous tab, `Ctrl+\` toggle split, List tree `Shift+ArrowRight`/`Shift+ArrowLeft` expand/collapse folder, `Ctrl+R` refresh pane, `F2` rename single item, `F5` copy to opposite pane, `F6` move to opposite pane, `F7`/`Ctrl+Shift+N` new folder, `Ctrl+Alt+N` new file, `Ctrl+Shift+Enter` open terminal here, `Ctrl+Shift+C` copy single or newline-joined multi-selection paths, `F8`/`Delete` trash, `Shift+Delete` permanent delete, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo, `Space` quick preview, `?` shortcuts modal, `/` search even on shifted keyboard layouts).
- **Safety and Teardown Guards:**
  - Calls `setStatus`, `setTabsState`, `setViewportSplit`, `setFocusedViewportPane`, and `showContextMenu` strictly while owning `stratomicon-files:files-browser`.
  - Suspends keyboard shortcuts, type-ahead jump, and context menus while `shell.isModalOpen()`, `shell.isContextMenuOpen()`, or a local modal/popover is active, and ignores already-handled (`defaultPrevented`) keyboard events.
  - Renders all untrusted filenames exclusively via `textContent`, `createElement`, `createElementNS`, `DocumentFragment`, and `replaceChildren`; composes Settings controls (`createCard`, `createSelect`, `role="switch"` `createToggle` including `Restore last session`, `createButton`), pane chrome (`createSurface`, `createIconButton`, `createInput`, `createBanner`, `createEmptyState`), and Inspector views through `context.ui.components` and `context.ui.theme.createStyleScope("sf")`, and prefers `shell.copyText` for clipboard path copies.
  - `activate(context)` returns `{ dispose, trimMemory }`, and `ui/stratomicon-files.js` exports `trimPluginMemory()` for host idle-memory trimming alongside a `document` `visibilitychange` handler that trims transient caches (address completion candidates, type-ahead buffer, inactive pane Open With and expanded subtree caches, and stale active subtree entries) after `30` s hidden. Host `context.signal` abort and explicit `dispose()` share an idempotent teardown that aborts the lifecycle `AbortController`, clears timers, cancels active search jobs, disposes drag, overlay, virtualizer, and type-ahead controllers, unwatches directories, unmounts all surfaces, and calls every Shell disposer.
