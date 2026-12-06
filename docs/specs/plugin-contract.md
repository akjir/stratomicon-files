# Stratomicon Files Plugin Contract (v0.1.0)

This specification defines the `0.1.0` manifest, configuration ruleset, path validation rules, dual-mode filesystem adapter contract, and App Shell UI behavior of `stratomicon-files`. Upstream host contracts live in Stratomicon's `STRAT-PLUGIN 0.3.0`, `STRAT-RULESET 0.5.0`, `STRAT-CONFIG 0.8.0`, and `UI Framework v1`; desktop host capabilities live in [`docs/specs/stratomicon-host-api-extensions.md`](stratomicon-host-api-extensions.md).

## 1. Manifest Contract (`plugin.nom`)

- Base framing: `NOM 1.0.0`, root entity `plugin`, `plugin_spec 0.3.0`.
- Identity and provenance: `id stratomicon-files`, `name "Stratomicon files"`, `version 0.1.0`, `origin external`.
- Forbidden Core-only declarations: MUST NOT declare `required true`, `ribbon_bottom`, `log:read`, or `log:manage`.
- Zero WASM: Omits any `wasm` block and `wasm:execute` permission (`RiskLevel::High`, `host_access`, `"High (Host access)"` because of desktop host permissions; each desktop permission requires explicit hash-pinned approval in Stratomicon Settings -> Plugins).
- Permissions: `config:read`, `config:write`, `file:read`, `file:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`.
- UI entry: `ui/stratomicon-files.js` with scoped stylesheet `ui/stratomicon-files.css` (omits `ui.tag_name`).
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
| `folders_first` | `bool` | `true`, `false` | `true` | Place folders before files in sorted views. |
| `view_mode` | `enum` | `list`, `grid`, `columns` | `list` | Default per-pane display mode. |
| `show_hidden` | `bool` | `true`, `false` | `false` | Include dot-prefixed entries in listings. |
| `start_split` | `bool` | `true`, `false` | `false` | Automatically open the vertical dual-pane split on entry. |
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
  - Each pane renders its own path breadcrumb / editable address bar (`Ctrl+L`, `Alt+D`, `Escape` cancels cleanly) directly below the Shell tabs, Back/Forward/Up/Search/New folder/Split buttons, collapsible inline search (`/` with `ext:jpg,png` and cancelable `jobId`), truncated-listing notice (`truncated: true`), Trash banner (`Empty Trash`), and three view modes (`list` with expandable `>` tree chevrons, `grid` with SVG placeholder cards, `columns` with compact list + Details & SVG placeholder).
- **Left Panel and Footer (`files-places`, `files-left-footer`):**
  - Renders `HOME` places/pinned folders (with `Rename...`, `Hide`/`Unpin`, `Trash` context menu and drag-drop support) and `VIEWS` (`Recents`, `Trash` with drag-to-Trash support).
  - Footer renders `?` (Keyboard shortcuts modal), View mode cycle button (`List` -> `Grid` -> `Columns`), and Sort popover trigger (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`).
- **Right Panel (`files-inspector`):**
  - Mirrors the focused pane's selection with the shared SVG placeholder preview, metadata table (`Created`, `Modified`, `Permissions`, `Symlink target`, `Location`, `Opens with`), and primary open action honoring the selected `Opens with` app ID (disabled when file launch is unavailable or on Trash entries).
- **Selection, Drag-and-Drop, and Shortcuts:**
  - Supports single click (updating entry selection classes and Inspector state in place without replacing entry DOM nodes), double-click (navigating into folders identically to `Open folder`, launching files in the OS default system viewer via `openWithApp(path, null)` or Vault `openFileExternally`, and opening Quick Preview for Trash entries), `Shift+Click` / `Shift+Arrow` range, `Ctrl+Click` / `Ctrl+Space` toggle, `Ctrl+Arrow` cursor move without selection change, `Ctrl+A`, and empty-space marquee rectangle selection.
  - Pointer drag-and-drop moves items by default and copies when `Ctrl` is held across same-pane folders, opposite split pane, breadcrumbs, sidebar places, and Trash. External OS file drops (`onExternalFileDrop`) copy dropped desktop paths into the hovered folder or active pane directory with `conflictPolicy: "rename"`.
  - Keyboard shortcuts include Folio bindings and Norton Commander dual-pane commands (`Tab` switch pane, `Ctrl+\` toggle split, `F2` rename, `F5` copy to opposite pane, `F6` move to opposite pane, `F7`/`Ctrl+Shift+N` new folder, `F8`/`Delete` trash, `Shift+Delete` permanent delete, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo, `Space` quick preview, `?` shortcuts modal).
- **Safety and Teardown Guards:**
  - Calls `setStatus`, `setTabsState`, `setViewportSplit`, `setFocusedViewportPane`, and `showContextMenu` strictly while owning `stratomicon-files:files-browser`.
  - Suspends keyboard shortcuts and context menus while `shell.isModalOpen()` or a local modal is active.
  - Renders all untrusted filenames exclusively via `textContent`, `createElement`, `createElementNS`, `DocumentFragment`, and `replaceChildren`.
  - `dispose()` aborts the lifecycle `AbortController`, clears timers, cancels active search jobs, disposes drag and overlay controllers, unwatches directories, unmounts all surfaces, and calls every Shell disposer.
