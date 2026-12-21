# Stratomicon Host API and Shell Extensions Reference (`STRAT-PLUGIN 0.3.0`)

This document specifies the desktop filesystem host capabilities, App Shell UI primitives, and shared UI kit extraction path implemented in Stratomicon `STRAT-PLUGIN 0.3.0` (`stratomicon-core`, `stratomicon-plugin`, `stratomicon-app`, and `frontend/`) and consumed by `stratomicon-files`.

> [!NOTE]
> Implemented in Stratomicon `STRAT-PLUGIN 0.3.0`. `stratomicon-files` (`0.1.0`) declares `plugin_spec 0.3.0` and all four desktop host permissions (`system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`). Before the user approves desktop host permissions in **Settings -> Plugins**, Stratomicon omits unapproved `context.systemFs` methods and `ui/fs_adapter.js` operates in Vault mode (`ui/fs_adapter_vault.js`). Once approved, Stratomicon live-reloads the plugin with full desktop System-FS capabilities.

## 1. Scope and Design Goals

1. **Target desktop platforms:** Windows and Linux (via Tauri desktop host and `stratomicon-core`). Mobile platforms remain out of scope for system filesystem browsing.
2. **Host-mediated security:** Zero WASM host imports, zero direct `fetch()`/`window.__TAURI__` access from plugins. All OS filesystem and process calls execute inside Stratomicon's audited Rust backend behind explicit manifest permissions and per-plugin user approval.
3. **Reuse `stratomicon-library`:** All path safety checks, MIME detection, UTC timestamp formatting, and identifier validation in the new host commands reuse `crates/stratomicon-library`.
4. **Incremental adoption:** Every host extension is optional and capability-discoverable at runtime so older Stratomicon builds continue operating cleanly in Vault v1 mode.

## 2. Manifest Permissions and Trust Policy (`STRAT-PLUGIN`)

Extend `STRAT-PLUGIN` manifest permissions and `PluginTrustPolicy` with four desktop-scoped capabilities:

| Permission | Origin | Risk Level | Approval Requirement | Unlocks |
| :--- | :--- | :--- | :--- | :--- |
| `system_fs:read` | Core or External | `High` | Explicit user approval in Settings -> Plugins (hash-pinned to `packageSha256`) | Read OS directory listings, file metadata, system places/drives, recent files, and directory watch events outside the active vault. |
| `system_fs:write` | Core or External | `High` | Explicit user approval (implies `system_fs:read` confirmation) | Create folders/files, rename, move, recursive copy/duplicate, compress/extract, permanent delete, and POSIX executable bit (`chmod +x` on Linux). |
| `system_fs:trash` | Core or External | `High` | Explicit user approval | Move items to OS Trash / Windows Recycle Bin, list Trash entries, restore from Trash, and empty Trash. |
| `os:launch` | Core or External | `High` | Explicit user approval | Query OS registered applications for a file/MIME (`Open With`), launch a file with a chosen application, and open a configured system terminal in a directory. |

**Security invariants:**
- Never grant `system_fs:*` or `os:launch` automatically when `plugins.allow_external` is enabled; require an explicit per-plugin approval button pinned to `packageSha256` (identical to the existing `wasm_sha256` approval UX in `frontend/plugins_view.js`).
- Reject NUL bytes, C0/C1/DEL control characters, and Unicode BiDi overrides via `stratomicon_library::is_forbidden_control_or_bidi` on every path and filename argument.
- Never silently follow symlinks during recursive copy, recursive delete, or compress; report symlink status explicitly and act on the link itself unless the caller opts in.
- Bound directory listings (`MAX_DIR_ENTRIES = 10_000` per page or cursor pagination) and emit cancelable job IDs for long-running copy/move/delete/compress tasks.

## 3. Desktop System Filesystem Host API (`context.systemFs`)

Expose a frozen `context.systemFs` API (backed by `ScopedPluginTransport` methods and Tauri IPC / HTTP commands) to active plugins holding the matching approved permissions.

### 3.1 Core Data Types

```ts
interface SystemPlaceEntry {
    id: string;
    icon: "home" | "folder" | "documents" | "download" | "music" | "image" | "video" | "hard-drive";
    kind: "home" | "user_dir" | "drive" | "mount";
    label: string;
    path: string;
}

interface SystemFsEntry {
    childCount: number | null;
    createdAtMs: number | null;
    extension: string;
    isDir: boolean;
    isExecutable: boolean;
    isHidden: boolean;
    isReadonly: boolean;
    isSymlink: boolean;
    mimeType: string;
    modifiedAtMs: number | null;
    name: string;
    path: string;
    permissionsText: string | null;
    sizeBytes: number;
    symlinkTarget: string | null;
}

interface SystemDirListing {
    entries: SystemFsEntry[];
    parentPath: string | null;
    path: string;
    truncated: boolean;
}

interface SystemTrashEntry {
    deletedAtMs: number | null;
    id: string;
    isDir: boolean;
    name: string;
    originalPath: string;
    sizeBytes: number;
    trashPath: string;
}

interface SystemAppInfo {
    id: string;
    isDefault: boolean;
    name: string;
}

interface SystemFsCapabilities {
    canChmod: boolean;
    canCompress: boolean;
    canOpenTerminal: boolean;
    canOpenWith: boolean;
    canRead: boolean;
    canRecents: boolean;
    canTrash: boolean;
    canWatch: boolean;
    canWrite: boolean;
    pathSeparator: "/" | "\\";
    platform: "linux" | "windows";
}
```

### 3.2 Host Methods (`context.systemFs`)

| Method | Permission | Purpose |
| :--- | :--- | :--- |
| `getCapabilities()` | *(none)* | Returns `SystemFsCapabilities` for feature gating without throwing. |
| `listPlaces()` | `system_fs:read` | Returns `SystemPlaceEntry[]`: home directory (`~`), XDG / Windows Known Folders (`Documents`, `Downloads`, `Music`, `Pictures`, `Videos`), and Windows drive letters / Linux mounts. |
| `listDirectory(path, { includeHidden? })` | `system_fs:read` | Lists immediate children of `path` with full `stat` metadata (`createdAtMs`, `modifiedAtMs`, `permissionsText`, `childCount` bounded). |
| `statPath(path)` | `system_fs:read` | Returns `SystemFsEntry` metadata for one path (used by Inspector and breadcrumb validation). |
| `searchDirectory(rootPath, { query, extensions?, includeHidden?, maxResults?, jobId? })` | `system_fs:read` | Bounded recursive search supporting name substring and extension filter (`ext:jpg,png`). Cancelable via `cancelJob(jobId)`. |
| `listRecents({ limit? })` | `system_fs:read` | Reads OS recent files (Linux XDG `recently-used.xbel`, Windows Recent folder) bounded to `<= 200` items. |
| `createDirectory(parentPath, name)` | `system_fs:write` | Creates a single child directory; rejects separators, traversal, and collisions. |
| `createFile(parentPath, name)` | `system_fs:write` | Creates a new empty file without overwriting existing entries. |
| `renameEntry(path, newName)` | `system_fs:write` | Renames a file or folder in place. |
| `moveEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Moves files and folders across directories (supports cross-pane drag-and-drop and `F6`). Returns per-item outcome list for Undo. |
| `copyEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Recursively copies files and folders (`F5`, `Ctrl+C`/`Ctrl+V`, `Ctrl`-drag, `Duplicate`). `conflictPolicy`: `"fail" \| "rename" \| "overwrite" \| "skip"`. |
| `deletePermanently(paths, { jobId? })` | `system_fs:write` | Permanently removes files or folders after explicit user confirmation (`Shift+Delete`). |
| `compressEntries(paths, targetArchivePath, { format?, jobId? })` | `system_fs:write` | Creates a `.zip` (or `.tar.gz` on Linux) archive from selected entries. |
| `setExecutable(path, executable)` | `system_fs:write` | Toggles POSIX `+x` mode bits on Linux (`no-op` / unsupported error on Windows). |
| `trashEntries(paths)` | `system_fs:trash` | Moves entries to OS Trash / Windows Recycle Bin (`Delete`) using the Rust `trash` crate (or OS-native APIs). |
| `listTrash()` | `system_fs:trash` | Returns `SystemTrashEntry[]` for the `Trash` view. |
| `restoreTrashEntries(ids)` | `system_fs:trash` | Restores selected items from OS Trash to their original paths. |
| `emptyTrash()` | `system_fs:trash` | Permanently empties the OS Trash after explicit user confirmation. |
| `listOpenWithApps(path)` | `os:launch` | Returns `SystemAppInfo[]` registered for the file's MIME/extension (Linux `.desktop` MIME associations / Windows `AssocQueryString` + Shell handlers). |
| `openWithApp(path, appId)` | `os:launch` | Launches `path` with the selected application (or system default when `appId` is `null`). |
| `openTerminal(directoryPath)` | `os:launch` | Launches the user's preferred terminal emulator (`$TERMINAL` / XDG / Omarchy terminal on Linux; Windows Terminal / PowerShell on Windows) with `cwd = directoryPath`. |
| `watchDirectory(path)` / `unwatchDirectory(watchId)` | `system_fs:read` | Watches an active tab directory and emits `core:fs:changed` (`{ watchId, path, changeKind }`) through the existing Core event stream. |
| `cancelJob(jobId)` | `system_fs:read` | Cancels an in-flight copy, move, delete, compress, or recursive search job (`Escape`). |

### 3.3 Vault API Enhancements (`STRAT-PLUGIN 0.3.0`, Implemented)

Implemented in Stratomicon `crates/stratomicon-core/src/files.rs` and `frontend/plugin_sandbox.js`:
- `VaultFileEntry` exposes `createdAtMs`, `modifiedAtMs`, `isHidden`, `mimeType`, `entityId`, and `entityDirective`.
- `context.files` (`file:write`) exposes `deleteVaultFile(relativePath)`, `deleteFolder(relativePath, { recursive })`, `copyVaultFile(source, target)`, and `moveFolder(oldRelativePath, newRelativePath)`.
- Reactive Core events include `core:entity:*` and `core:folder:deleted` alongside legacy `core:document:*` aliases.

## 4. App Shell UI Extensions (`frontend/`)

These four small primitives belong in Stratomicon's App Shell (`context.shell`) because they require top-level stacking, single-instance coordination, and `shell.isModalOpen()` synchronization across all plugins:

### 4.1 Context Menu Submenus (`frontend/context_menu.js`)

Extend `ContextMenuItem` with an optional nested submenu:

```ts
type ContextMenuItem =
    | { type: "separator" }
    | {
          checked?: boolean;
          children?: ContextMenuItem[];
          danger?: boolean;
          disabled?: boolean;
          icon?: string;
          label: string;
          onSelect?: () => void;
          shortcut?: string;
          type?: "item";
      };
```

Behavior:
- Items with non-empty `children` render a trailing right-chevron indicator (`>`) and open an aligned cascading submenu on hover, `ArrowRight`, or `Enter`.
- `ArrowLeft` closes the active submenu and returns focus to the parent item; `Escape` closes the entire menu tree.
- Required by `Open With >` and `Share >` in `stratomicon-files`, and reusable by `app-base` (for example block conversions or template insertion).

### 4.2 Shell-Tracked Dialog and Popover Primitives (`frontend/shell_plugins.js`)

Add active-owner-guarded modal and popover helpers tracked automatically by `shell.isModalOpen()`:

```ts
interface ShellDialogSpec {
    body?: string | ((container: HTMLElement) => (() => void) | void);
    confirmDanger?: boolean;
    confirmLabel?: string;
    cancelLabel?: string;
    title: string;
    width?: "sm" | "md" | "lg";
}

interface ShellPromptSpec {
    confirmLabel?: string;
    defaultValue?: string;
    label?: string;
    placeholder?: string;
    selectStem?: boolean;
    title: string;
    validate?: (value: string) => string | null;
}

interface ShellPopoverSpec {
    anchor: HTMLElement;
    align?: "start" | "end";
    ariaLabel: string;
    mount: (container: HTMLElement, close: () => void) => (() => void) | void;
    placement?: "top" | "bottom";
}
```

Methods on `ShellPluginApi`:
- `shell.showConfirm(spec: ShellDialogSpec): Promise<boolean>`
- `shell.showPrompt(spec: ShellPromptSpec): Promise<string | null>`
- `shell.showDialog(spec: ShellDialogSpec): { close: () => void }` (for custom overlays such as Keyboard shortcuts or Quick Preview)
- `shell.showPopover(spec: ShellPopoverSpec): { close: () => void }` (for anchored controls such as the Sort popover)

While any Shell dialog is open, `shell.isModalOpen()` MUST return `true` so global plugin shortcuts and context menus suspend cleanly without plugins attaching raw elements to `document.body`.

### 4.3 Expanded Shell Icon Tokens (`frontend/shell_icons.js`)

Add standard monochrome 24x24 stroke icon tokens to `ICON_DEFINITIONS`:
- Navigation and places: `home`, `hard-drive`, `clock`, `trash`, `pin`, `download`, `chevron-right`, `chevron-up`, `arrow-up`, `external-link`.
- Views and sorting: `list`, `grid`, `columns`, `sort`, `eye`, `eye-off`.
- File types and actions: `image`, `music`, `video`, `code`, `archive`, `terminal`, `cut`, `paste`, `undo`, `redo`, `keyboard`, `folder-open`.

### 4.4 Desktop External OS Drag-and-Drop Bridge (`frontend/shell_host.js`, Optional)

On Tauri desktop (Windows and Linux), forward native OS file drop events (`tauri://drag-enter`, `tauri://drag-over`, `tauri://drag-drop`, `tauri://drag-leave`) to the active Viewport plugin via an opt-in hook on `registerViewport`:

```ts
onExternalFileDrop?: (payload: {
    clientX: number;
    clientY: number;
    paneId: ViewportPaneId;
    paths: string[];
}) => void;
```

### 4.5 Per-Vault Workspace Session State (`context.state`) and Split Divider Ratio (`frontend/shell_session_state.js`, `frontend/shell_viewport.js`)

Stratomicon injects a frozen per-vault `context.state` capability API (`PluginStateApi`: `registerProvider`, `markDirty`, `load`, `save`, `clear`, `isEnabled`, `runRestore`) into every active UI plugin with zero extra manifest permissions, governed per vault by **Settings -> General -> Restore workspace state** (`app.restore_workspace_state`) and **Reset saved state**:

- External plugin entries are persisted in `<app_local_data_dir>/vaults/<vault_id>/workspace_state.json`, bounded to `64 KiB` UTF-8 JSON and max JSON depth `16` per plugin.
- Shell exposes `shell.getViewportLayout().splitRatio`, `shell.setViewportSplit(split, { focusPane, ratio })`, `shell.getVaultEpoch()`, and reserved events `viewport:split-ratio-changed` (`{ pluginId, ratio, viewportId }`) and `session-state:changed` (`{ enabled }`).
- `context.ui.splitWorkspace` exposes `serializeSplitWorkspace` and `hydrateSplitWorkspace` (`frontend/stratomicon-ui/split_workspace_codec.js`) for schema-versioned tab/history persistence and reconciliation.
- Ambient host type definitions live in Stratomicon `frontend/types/*.d.ts` (mirrored in `types/stratomicon-plugin.d.ts`).

## 5. Shared UI Kit Integration (`stratomicon-ui` / `context.ui`, `STRAT-UIKIT 0.1.0-draft`)

The eight reusable UI kit modules live inside Stratomicon under `frontend/stratomicon-ui/` (`STRATOMICON_UI`, `version: "1.0.0"`) with companion stylesheet `frontend/stratomicon-ui/stratomicon-ui.css` linked in `frontend/index.html` and injected as deeply frozen `context.ui` across UI plugins, `.nom` handlers, and file handlers (see [ADR 0003](../decisions/0003-host-provided-stratomicon-ui.md)):

| Module (`frontend/stratomicon-ui/`) | `context.ui` Namespace | Shared Responsibility | Overlap with `app-base` |
| :--- | :--- | :--- | :--- |
| `components.js` | `context.ui.components` | Composable safe-DOM `STRAT-UI` widgets (`createSurface`, `createCard`, `createFramedCard`, `createButton`, `createIconButton`, `createInput`, `createSelect`, `createTextarea`, `createToggle`, `createField`, `createBadge`, `createBanner`, `createToolbar`, `createSection`, `createListRow`, `createEmptyState`). | Settings cards, framed block cards, forms, and action buttons |
| `dom_helpers.js` | `context.ui.dom` | Safe DOM factories, class composition (`composeClasses`), child mounting, SVG namespace builder (`stroke-width: 1.8`), `<kbd>` badges, editable-target check, bounding-rect helper. | `workspace_dom.js`, `shell_icons.js` |
| `theme_helpers.js` | `context.ui.theme` | Frozen Tier 2 `UI_TOKENS`, `UI_Z_INDEX` ceilings, live computed theme readers (`getActiveTheme`, `readToken`, `readThemeSnapshot`, `tokenVar`), and validated plugin scoping (`createStyleScope`). | Theme token helpers and scoped plugin stylesheets |
| `split_workspace.js` | `context.ui.splitWorkspace` | Domain-agnostic dual-pane `left`/`right` tab state (`key`/`data` locations, plugin-owned `tab.state`, `getHistoryState`/`setHistoryState`, `serializeSplitWorkspace`/`hydrateSplitWorkspace`, `closeOtherTabs`, `mapTab`, `onMoveTab`, empty-pane collapse with right-to-left promotion). | `workspace_model.js`, `workspace_pane_state.js`, `navigation_controller.js` |
| `selection_engine.js` | `context.ui.selection` | Multi-select state machine (`Click`, `Shift+Click`, `Ctrl+Click`, `Ctrl+Space`, `Ctrl+A`, ordered `getSelectedIds`, cursor move without selection change, marquee box hit-test). | Future multi-file selection in `app-base` explorer |
| `pointer_drag.js` | `context.ui.pointerDrag` | Pointer-capture drag controller with threshold, floating multi-item ghost, reorder default + opt-in `enableCopyMode` Move vs Ctrl-Copy mode, `sourceZone`, edge auto-scroll, Escape cancel, and click suppression. | Generalizes `app-base`'s `file_tree_drag.js` |
| `overlay_service.js` | `context.ui.overlays` | Unified Dialog / Prompt / Confirm / Choice (`{ actionId, applyToAll }`) / Popover / Shortcuts Modal facade delegating to `shell.showDialog`/`shell.showPopover` when present and falling back to safe DOM overlays. | Quick Switcher, confirm dialogs, future shortcut cheatsheets |
| `shortcut_manager.js` | `context.ui.shortcuts` | Active-viewport and `isModalOpen()` guarded keyboard dispatcher, section catalog builder (`buildShortcutSections`, `getSections`), and keycap formatter. | `app-base` global shortcut handler + Raw edit shortcut card |

**Delivered runtime contract:** Stratomicon serves `frontend/stratomicon-ui/stratomicon-ui.css` directly from `frontend/index.html` and injects deeply frozen `context.ui` (`version: "1.0.0"`) so plugins consume shared primitives without bundling duplicate copies inside `.nomp` archives.
