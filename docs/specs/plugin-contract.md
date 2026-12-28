# Stratomicon Files Plugin Contract (v0.1.0)

This specification defines the `0.1.0` manifest, configuration ruleset, path validation rules, dual-mode filesystem adapter contract, and Tile App Shell UI behavior of `stratomicon-files`. Upstream host contracts live in Stratomicon's `STRAT-PLUGIN 0.4.0`, `STRAT-RULESET 0.5.0`, `STRAT-CONFIG 0.8.0`, `STRAT-UI 0.1.0-draft`, `STRAT-UIKIT 0.1.0-draft`, and `UI Framework 0.3.0-draft`; desktop host capabilities live in [`docs/specs/stratomicon-host-api-extensions.md`](stratomicon-host-api-extensions.md).

## 1. Manifest Contract (`plugin.nom`)

- Base framing: `NOM 1.0.0`, root entity `plugin`, `plugin_spec 0.4.0`.
- Identity and provenance: `id stratomicon-files`, `name "Stratomicon files"`, `version 0.1.0`, `origin external`.
- Forbidden Core-only declarations: MUST NOT declare `required true`, `ribbon_bottom`, `log:read`, or `log:manage`.
- Zero WASM: Omits any `wasm` block and `wasm:execute` permission (`RiskLevel::High`, `host_access`, `"High (Host access)"` because of desktop host permissions; each desktop permission requires explicit hash-pinned approval in Stratomicon Settings -> Plugins).
- Permissions: `config:read`, `config:write`, `file:read`, `file:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`.
- UI entry: `ui/stratomicon-files.js` with scoped stylesheet `ui/stratomicon-files.css` (omits `ui.tag_name`). Requires Stratomicon's host-injected 7-namespace `context.ui` (`stratomicon-ui` v`1.0.0`, `components`/`dom`/`overlays`/`pointerDrag`/`selection`/`shortcuts`/`theme`, backed by `frontend/stratomicon-ui/` and `stratomicon-ui.css`); `activate(context)` rejects cleanly if `context.ui` is missing or incomplete.
- Declared UI slots:
  - `files-browser` (`region window`, `icon folder`, `window_mode multi`, `placement top`, `min_width 360`, `min_height 260`, `default false`, `order 35`)
  - `files-settings` (`region settings`, `order 40`)
- Declarative config ruleset: `ruleset_file` targeting `rulesets/config.nom`, `config_section` declaring `section config` with `tier_policy portable`.

## 2. Configuration Schema (`rulesets/config.nom`)

`stratomicon-files::config` (applying to `config` with `unknown_fields reject`) defines:

| Field | Type | Allowed Values / Bounds | Default | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `sort_by` | `enum` | `name`, `kind`, `newest`, `oldest`, `size` | `name` | Active directory sort field. |
| `sort_direction` | `enum` | `asc`, `desc` | `asc` | Active directory sort direction. |
| `folders_first` | `bool` | `true`, `false` | `true` | Place folders before files in sorted views. |
| `view_mode` | `enum` | `list`, `grid`, `columns` | `list` | Default display mode for new windows. |
| `show_hidden` | `bool` | `true`, `false` | `false` | Include dot-prefixed entries in listings. |
| `restore_session` | `bool` | `true`, `false` | `false` | Legacy fallback toggle for hosts without `context.state`; ignored when host-managed workspace state is active. |
| `session_path` | `string` | `1..=512` chars | *(omitted)* | Legacy fallback directory path when `context.state` is unavailable. |
| `pinned_paths` | `string` (`rest`) | `1..=64` strings, `1..=512` chars | *(omitted)* | User-pinned sidebar folder paths. |
| `hidden_places` | `string` (`rest`) | `1..=64` strings, `1..=512` chars | *(omitted)* | Sidebar places hidden by the user. |

## 3. Path Validation Rules

`ui/file_browser_paths.js` enforces strict input validation prior to any navigation or host mutation:

- **Single segments (`isSafeSingleSegment`):** Non-empty UTF-8 `<= 256` bytes, no `/`, `\`, `:`, `%2F`, `%5C`, leading/trailing whitespace, `.` or `..`, `.stratomicon`, or control/BiDi scalars.
- **Vault-relative paths (`isSafeVaultRelativePath`):** Forward slashes `/` only, `<= 256` bytes, `<= 32` segments, no leading/trailing `/`, no traversal segments, no `.stratomicon` root segment, no NUL/C0/DEL/C1/BiDi scalars.
- **Desktop System-FS paths (`isSafeSystemPath`):** Absolute POSIX (`/`, `~`, `~/...`, `~\...`) or Windows drive (`C:\...`, `C:/...`) paths `<= 4096` bytes, rejecting `.`/`..` segments and NUL/C0/DEL/C1/BiDi scalars; `expandHomeShorthand` expands leading `~` against the host home path prior to navigation.

## 4. Tile App Shell UI Surfaces and Behavior

- **Isolated External Iframe Lifecycle (`activate(context)`):**
  - Registers only `files-browser` (`shell.registerWindowType`) and `files-settings` (`shell.registerSettingsSection`).
  - Does NOT boot the explorer runtime or register `context.state` during `activate()` so the standalone Settings iframe (`files-settings`) never races with the explorer window's persisted session state.
- **Tile Window (`stratomicon-files:files-browser`):**
  - Registers `{ id: "files-browser", icon: "folder", title: "Files", windowMode: "multi", placement: "top", minWidth: 360, minHeight: 260, default: false, order: 35, mount(windowContext) }`.
  - Renders a single explorer view per window with zero internal tabs and zero internal vertical split (`ui/file_browser_workspace.js`). Users spawn additional side-by-side windows via the toolbar `New window` button, folder context-menu `Open in new window` (`launchParams.initialPath`), or Command Palette `New Files window`.
  - Updates per-field deduplicated window header metadata (`setTitle` set to the active folder name, home label, `Vault`, `Recents`, or `Trash` so the Fast Window Switcher and top-bar switcher pill display the current folder instead of a static `"Files"` label; `setSubtitle` set to the full parent-qualified path when distinct from the title; `setHeaderBadge`; and one-time `setHeaderActions`), including during background/hidden-workspace state restores. Registers Command Palette commands (`shell.registerCommand`: `new-window`, `new-folder`, `new-file`, `cycle-view-mode`, `toggle-hidden`, `open-shortcuts`; forwarding commands to the focused sibling window), registers `windowShell.registerDropTarget` for `STRAT-PLUGIN-024` cross-window drag and drop, binds `windowShell.onExternalFileDrop`, and registers `windowShell.onCaptureCloseState` / `restoredState` for Tile Shell window Undo.
  - Renders a breadcrumb / editable address bar (`Ctrl+L`, `Tab`/`Shift+Tab` directory completion with longest-common-prefix expansion and candidate cycling, `Escape` cancels cleanly), Back (`Ctrl+[`), Forward (`Ctrl+]`), Up (`Backspace`), Search, New folder, and New window buttons, collapsible inline search (`/` with `ext:jpg,png` and cancelable `jobId`, plus local filtering in `Recents` and `Trash`), truncated-listing notice (`truncated: true`), Trash banner (`Empty Trash`), and three view modes (`list` with sticky clickable `Name`, `Size`, and `Modified` sort column headers plus expandable `>` tree chevrons, `grid` with SVG placeholder cards, `columns` with compact list + Details & SVG placeholder). Per-window view mode switches (`Ctrl+1`/`2`/`3` or footer cycle) stay isolated per window without overwriting the global `view_mode` default.
  - Applies natural alphanumeric sorting (`Intl.Collator` with `numeric: true`) and directional sort toggles (`asc`/`desc`) synchronized across List column headers and the Sort popover.
  - Enables windowed virtualization (>200 entries) across `list`, `grid`, and `columns` views with top/bottom spacers, animation-frame-coalesced scroll/resize updates, and viewport-aware cursor scroll targeting.
  - Search results and `Recents` display concise relative parent subpaths, wrap matched text spans in safe-DOM `<mark>` elements, and expose `Open containing folder` in the entry context menu. Entries surface state indicators and badges for `hidden`, `symlink`, `executable`, and `readonly` flags.
  - **Per-vault multi-window host session state (`context.state`):** When Stratomicon provides `context.state`, mounted `files-browser` windows register a `version: 2` provider (`ui/file_browser_workspace_state.js`) storing `{ mode, defaultWindow, windows }` (synchronized across open sibling windows via `${pluginId}:window-state*` and `${pluginId}:window-closed`, stripping transient search and tree-expansion state, and progressively compacting below `56,000` UTF-8 bytes so payloads stay within Stratomicon's `64 KiB` external-plugin quota). Restoration verifies directories asynchronously in deduplicated bounded batches, preserves Vault root `""`, capability-gated `Recents`/`Trash` views, and per-window `viewMode`, migrates legacy `version: 1` split snapshots to single-window state, and returns `false` on version/mode mismatch or missing target directories so Stratomicon resets stale state. On hosts without `context.state`, the legacy `restore_session` / `session_path` `config.nom` fallback remains active (`250` ms debounce).
- **Window Drawers (`windowShell.registerDrawerView`):**
  - Left drawer (`files-places`, `default: true`): Combines scrollable grouped sections `HOME` (user places), `PINNED` (pinned folders supporting drag-to-pin folder drops and drag-reordering, plus `Unpin`), `DEVICES` (OS drives/mounts), and `VIEWS` (`Recents`, `Trash` with drag-to-Trash support) above a sticky `.sf-left-footer` (`?` Keyboard shortcuts modal, View mode cycle `List` -> `Grid` -> `Columns`, and Sort popover toggle trigger).
  - Right drawer (`files-inspector`, `default: true`): Mirrors the window's selection with the shared SVG placeholder preview, metadata table (`Created`, `Modified`, `Permissions`, `Symlink target`, `Location`, `Opens with`), and primary open action whose label and launch target update live when `Opens with` changes.
- **In-Window Status Bar (`.sf-status-bar`) and Notifications:**
  - Displays the active filesystem mode (`System` or `Vault`), total item count in the window, selected item count with selected file byte totals (`formatFileSize`), transient status feedback, and an actionable `Undo` button for undoable file mutations, paired with `shell.notify(message, tone)`.
- **Standalone Settings Section (`files-settings`):**
  - Mounts an isolated card reading/writing `config.nom` via `context.config`, probing capabilities via `createFsAdapter`, synchronizing bi-directionally with open explorer windows over `core:config:changed` and `${pluginId}:config-updated`, displaying a live host session-state note (or legacy `Restore last session` switch), and providing an `Open Files` launcher button (`spawnWindow("stratomicon-files:files-browser")` before `closeSettings()`).
- **Selection, Copy/Move Conflict Resolution, Cross-Window Drag-and-Drop, and Shortcuts:**
  - Supports single click (in-place selection sync without detaching entry DOM nodes), clicking empty pane space to clear selection, double-click (navigating into folders, launching System-FS files via File handling or `openWithApp(path, null)`, opening Vault files via `shell.openVaultFile(relativePath)` while retaining `Open externally` in the Vault file context menu, and opening Quick Preview for Trash entries), `Shift+Click` / `Shift+Arrow` range, `Ctrl+Click` / `Ctrl+Space` toggle, `Ctrl+Arrow` cursor move, `Ctrl+A`, 2D Grid stepping, viewport-scaled `PageUp`/`PageDown`, incremental printable-key type-ahead filename jump, and empty-space marquee rectangle selection.
  - Returning to a parent or ancestor directory (`ArrowLeft`, `Backspace`, Up button, `Ctrl+[`, Back button, or ancestor breadcrumb) selects and focuses the departed child folder; Back/Forward (`Ctrl+[` / `Ctrl+]`, mouse buttons 3/4) restore remembered per-entry focus paths, and collapsing an expanded inline tree folder focuses that folder when a descendant was selected.
  - Entry drags use `STRAT-PLUGIN-024` (`windowShell.startDrag` + `windowShell.registerDropTarget` via `ui/file_browser_transfer_drag.js`) across same-window folders/breadcrumbs/sidebar (`PINNED`, `HOME`, `Trash`), sibling `stratomicon-files` windows, and Stratomicon's Vault Workspace (`app-docs`), emitting `stratomicon/vault-files`, `stratomicon/system-fs-entries`, or dual offers for non-symlink in-vault Desktop entries. Sidebar pin drag-reordering stays local on `context.ui.pointerDrag`.
  - Cross-directory copy, move, paste, cross-window drag-and-drop, and external OS file drops (`windowShell.onExternalFileDrop`) probe conflicts with `conflictPolicy: "fail"` and open a Folio-aligned conflict dialog (`"<name>" already exists in <folder>.`) with `Replace`, `Skip`, default-focused `Keep both`, and batch `Apply to remaining N items`. Desktop System-FS transfers touching the active vault route through `ui/fs_adapter_vault_bridge.js` (`context.files`) to keep the Vault index synchronized.
  - Reserves zero `Alt+ArrowLeft`/`Alt+ArrowRight`/`Alt+D` bindings and leaves removed tab/split shortcuts (`Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Ctrl+\`, `F5`, `F6`) unbound; retains `Alt+Home`, `Ctrl+L`, `Ctrl+[`, `Ctrl+]`, `Shift+ArrowRight`/`Shift+ArrowLeft` (List tree), `Ctrl+1`/`2`/`3`, `Ctrl+H`, `Ctrl+P`, `Ctrl+R`, `F2`, `F7`/`Ctrl+Shift+N`, `Ctrl+Alt+N`, `Ctrl+Shift+Enter`, `Ctrl+Shift+C`, `F8`/`Delete`, `Shift+Delete`, `Ctrl+Z`/`Ctrl+Shift+Z`, `Space`, `?`, and `/`.
- **Safety, In-Iframe Context Menu, and Teardown Guards:**
  - Renders floating context menus and cascading `Open with >` submenus inside the plugin document via `ui/file_browser_context_menu.js` (`z-index <= 1200`).
  - Suspends keyboard shortcuts, type-ahead jump, and context menus while `document.visibilityState === "hidden"`, `shell.isModalOpen()`, `contextMenu.isOpen()`, or a local modal/popover is active, and ignores already-handled (`defaultPrevented`) keyboard events.
  - Renders all untrusted filenames exclusively via safe DOM APIs (`textContent`, `createElement`, `createElementNS`, `DocumentFragment`, `replaceChildren`) and `context.ui.components` / `context.ui.theme.createStyleScope("sf")`.
  - `activate(context)` returns `{ dispose, trimMemory }`, and `ui/stratomicon-files.js` exports `trimPluginMemory()` alongside a `visibilitychange` handler that trims transient caches after `30` s hidden and re-hydrates deferred dirty state when returning to visible. Host `context.signal`, `windowContext.signal`, and explicit `dispose()` share an idempotent teardown disposing all controllers, watchers, surfaces, commands, drawers, event listeners, and `context.state` providers.
