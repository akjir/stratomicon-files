# Stratomicon Host API and Tile App Shell Reference (`STRAT-PLUGIN 0.5.0`)

Desktop filesystem host APIs, Tile App Shell window/drawer APIs, external iframe sandbox (`plugin-bridge/1`), and
shared 7-namespace `context.ui` consumed by `stratomicon-files` under `STRAT-PLUGIN 0.5.0`.

> [!NOTE]
> `stratomicon-files` (`0.22.0`) declares `plugin_spec 0.5.0`, per-slot entries (`files_window_entry.js`,
> `files_settings_entry.js`), clipboard (`clipboard:read`/`write`), and desktop permissions (`system_fs:*`,
> `os:launch`). Before desktop approval in **Settings -> Plugins**, unapproved `context.systemFs` methods are omitted
> and `fs_adapter.js` runs in Vault mode (`fs_adapter_vault.js`); after approval, Stratomicon live-reloads into full
> System-FS mode.

## 1. Scope and Design Goals

1. **Desktop platforms:** Windows and Linux via Tauri host and `stratomicon-core` (mobile/macOS out of scope).
2. **Iframe isolation:** External plugins (`origin external`) run each slot in `<iframe sandbox="allow-scripts">` over
   `MessageChannel` (`plugin-bridge/1`); zero WASM, `fetch()`, or `window.__TAURI__`.
3. **Reuse `stratomicon-library`:** Host commands reuse `crates/stratomicon-library` for path safety, MIME, and UTC.
4. **Capability probing:** All System-FS and Vault capabilities are probed asynchronously for partial-grant hosts.

## 2. Manifest Permissions and Trust Policy (`STRAT-PLUGIN 0.5.0`)

| Permission | Origin | Risk Level | Approval Requirement | Unlocks |
| :--- | :--- | :--- | :--- | :--- |
| `clipboard:read` | Core or External | `Medium` / `High` | Declared in `plugin.nom`, approved in **Settings -> Plugins** (hash-pinned) | Read unified Shell clipboard (`shell.clipboard.read`, `onPaste`/`onProbe`), including OS file lists. |
| `clipboard:write` | Core or External | `Medium` / `High` | Declared in `plugin.nom`, approved in **Settings -> Plugins** (hash-pinned) | Write/clear Shell clipboard (`shell.clipboard.write`/`clear`, `onCopy`/`onCut`) and `shell.copyText`. |
| `system_fs:read` | Core or External | `High` | Explicit user approval pinned to `packageSha256` | Read OS directories, stat metadata, places/drives, recents, and directory watches outside vault. |
| `system_fs:write` | Core or External | `High` | Explicit user approval (implies `system_fs:read`) | Create, rename, move, copy, compress, permanent delete, and Linux POSIX `+x`. |
| `system_fs:trash` | Core or External | `High` | Explicit user approval | Move to OS Trash / Recycle Bin, list Trash, restore, and empty Trash. |
| `os:launch` | Core or External | `High` | Explicit user approval | Query registered apps (`Open With`), launch files, and open system terminal in a directory. |

**Security invariants:**
- Never auto-grant `system_fs:*` or `os:launch` when `plugins.allow_external` is enabled; require hash-pinned approval.
- Over `plugin-bridge/1`, `openWithApp` and `openTerminal` require `isAuthorizedInteractive()` AND
  `navigator.userActivation.isActive`; `deletePermanently`, `emptyTrash`, and `setExecutable` require
  `isAuthorizedInteractive()`.
- Reject NUL, C0/C1/DEL controls, and BiDi overrides on every path/filename; never silently follow symlinks during
  recursive copy/delete/compress; bound directory listings (`MAX_DIR_ENTRIES = 10_000`) with cancelable `jobId`s.

## 3. Desktop System Filesystem Host API (`context.systemFs`)

Frozen `context.systemFs` API (proxied over `plugin-bridge/1` for external iframes) gated by approved permissions.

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
| `listPlaces()` | `system_fs:read` | Returns `SystemPlaceEntry[]`: home (`~`), XDG / Known Folders, drives/mounts. |
| `listDirectory(path, { includeHidden? })` | `system_fs:read` | Lists immediate children with full `stat` metadata (`childCount` bounded). |
| `statPath(path)` | `system_fs:read` | Returns `SystemFsEntry` metadata for one path. |
| `searchDirectory(rootPath, { query, extensions?, includeHidden?, maxResults?, jobId? })` | `system_fs:read` | Bounded recursive name/extension (`ext:jpg,png`) search; cancelable via `cancelJob`. |
| `listRecents({ limit? })` | `system_fs:read` | Reads OS recent files bounded to `<= 200` items. |
| `createDirectory(parentPath, name)` | `system_fs:write` | Creates a single child directory; rejects separators, traversal, collisions. |
| `createFile(parentPath, name)` | `system_fs:write` | Creates an empty file without overwriting existing entries. |
| `renameEntry(path, newName)` | `system_fs:write` | Renames a file or folder in place. |
| `moveEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Moves entries across directories; returns per-item outcomes for Undo. |
| `copyEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Recursively copies entries (`conflictPolicy`: `"fail" \| "rename" \| "overwrite" \| "skip"`). |
| `deletePermanently(paths, { jobId? })` | `system_fs:write` | Permanently removes files/folders after confirmation (`Shift+Delete`). |
| `compressEntries(paths, targetArchivePath, { format?, jobId? })` | `system_fs:write` | Creates a `.zip` or `.tar.gz` archive from selected entries. |
| `setExecutable(path, executable)` | `system_fs:write` | Toggles POSIX `+x` mode bits on Linux. |
| `trashEntries(paths)` | `system_fs:trash` | Moves entries to OS Trash / Windows Recycle Bin (`Delete`). |
| `listTrash()` | `system_fs:trash` | Returns `SystemTrashEntry[]` for the `Trash` view. |
| `restoreTrashEntries(ids)` | `system_fs:trash` | Restores selected Trash entries to their original paths. |
| `emptyTrash()` | `system_fs:trash` | Permanently empties OS Trash after confirmation. |
| `listOpenWithApps(path)` | `os:launch` | Returns `SystemAppInfo[]` registered for the file's MIME/extension. |
| `openWithApp(path, appId)` | `os:launch` | Launches `path` with chosen app (or OS default when `appId === null`). |
| `openTerminal(directoryPath)` | `os:launch` | Launches the user's preferred terminal with `cwd = directoryPath`. |
| `watchDirectory(path)` / `unwatchDirectory(watchId)` | `system_fs:read` | Watches active directory and emits `core:fs:changed` (`{ watchId, path, changeKind }`). |
| `cancelJob(jobId)` | `system_fs:read` | Cancels an in-flight copy, move, delete, compress, or search job. |

### 3.3 Vault API Surface (`STRAT-PLUGIN 0.5.0` / `plugin-bridge/1`)

| Host Surface | Contract & Plugin Usage |
| :--- | :--- |
| `VaultFileEntry` | Exposes `createdAtMs`, `modifiedAtMs`, `isHidden`, `isSidecar`, `mimeType`, `entityId`, `entityDirective` (non-dot `.xmp` sidecars render normally). |
| `context.files` (`file:write`) | `createRawTextFile` (preferred over `saveRawTextFile`), `deleteVaultFile`, `deleteFolder({ recursive })`, `copyVaultFile`, `copyFolder` (with `self_target` guard), `moveFolder`. |
| `shell.openVaultFile(rel, opts)` | Opens Vault files via **Settings -> File handling** forwarding `{ mimeType?, siblings? }` (`<= 4096` items / `512 KiB` UTF-8); `transport.openFileExternally` backs Vault `Open externally`. |
| `shell.openSystemFile(abs, opts)` | Authoritative desktop File handling router (in-vault -> `openVaultFile`, out-of-vault grant, or `false` -> `openWithApp(path, null)`); skipped for symlinks. |
| `context.transport` & events | `plugin-bridge/1` delivers Core events (`canWatch: true`) and omits `revealFileInExplorer` (gate `canReveal` on `typeof`). Topics: `core:file:*`, `folder:*`, `entity:*`, `document:*`, `fs:changed`, `index:rebuilt`, `vault:opened/closed`, `settings:changed`, `plugins:changed`, `resync`. |

### 3.4 Central Thumbnails (`context.thumbnails`) and Tier B Previews (`context.previews`)

Zero extra permissions beyond `file:read` (vault) and approved `system_fs:read` (system).

- **`context.thumbnails.createPool({ maxConcurrent, maxEntries })` & `trimMemory()`:**
  - Host pool handles concurrency (`1..=8`, Files uses `4`), priority queue (`"high"`/`"low"`), singleflight dedup,
    ref-counted LRU (`16..=512`, Files uses `96`) with `handle.release()` Blob revocation, `prefetch()`, `bindImage()`,
    `getStats()`, `trimMemory()`, `dispose()`, and `memory:trim`.
  - Params: `target` (`{ kind: "vault", relativePath }` or `{ kind: "system", path }`), `size` (`"sm"` 64px, `"md"`
    256px, `"lg"` 512px, `"xl"` 1024px), `preserveAnimation` (`GIF`/`WebP`/`APNG` `<= 8 MiB`), `cacheBustToken`.
  - Returns `{ status: "ready", url, width, height, sourceWidth, sourceHeight, contentType, animated, cacheHit, etag,
    providerId, release() }` or `{ status: "unsupported", animated, mimeType }`. Operational errors reject with
    `error.code` (`thumbnail_timeout`, `thumbnail_not_found`, etc.); teardown codes (`aborted`, `plugin_unloaded`) are
    non-diagnostic. Never fall back to raw file bytes.
- **`context.previews.inspect({ target })`:**
  - Returns `FilePreview`: `{ animated, coverRelativePath, excerptLines, fileName, height, kind, metadata, mimeType,
    sizeBytes, thumbnailSupported, title, width }` (`kind`: `"archive" | "audio" | "binary" | "document" | "folder" |
    "image" | "pdf" | "text" | "video"`; up to `16` text lines or `20` archive/folder names).
  - `file_browser_preview_cache.js` caches `64` previews; `file_browser_thumbnails.js` coordinates pool, guards, error
    cache, and `IntersectionObserver` scopes.

## 4. Tile App Shell APIs (`STRAT-PLUGIN 0.5.0`)

### 4.1 Shell, Settings, Watchers, and Commands (`context.shell`, `context.settings`)

| Method / Event | Contract |
| :--- | :--- |
| `shell.mountWindowSlot(slotId, mount)` | Mounts `files-browser` from `plugin.nom` metadata (replaces removed `registerWindowType`). |
| `shell.registerSettingsSection(spec)` | Mounts isolated `files-settings` iframe (`ui/entries/files_settings_entry.js`). |
| `context.settings` (`get`/`getAll`/`set`/`setBatch`/`remove`/`watch`) | Device-bucket (`storage_bucket device`) preferences gated by `settings:read`/`write`; `watch` coalesces `core:settings:changed`/`core:resync` with epoch guards. |
| `shell.watchVault(opts, cb)` | Coalesces vault file/folder/index/sync/resync/open/close into typed batches (`delta`, `full`, `vault_opened`, `vault_closed`) with `vaultEpoch` filtering. |
| `shell.registerCommand(spec)` | Host-routed Command Palette commands (`new-window` `spawn_or_focus`; window actions `focused_window`; `windowTypeId: "stratomicon-files:files-browser"`). |
| `shell.registerAction(spec)` | `STRAT-PLUGIN-023` contextual action `open-in-files` (`vault-file`, `vault-folder`, `nom-entity`, `menuGroup: "navigation"`, `menuOrder: 40`, `routing: "spawn_or_focus"`). |
| `shell.openContextMenu(spec)` | Tier 4 host overlay (classic/radial pie, marking mode, `Shift+Right-Click`, host auto-budgeting, cross-plugin contributions for `vault-file`/`vault-folder` <= 128 chars). |
| `shell.spawnWindow` / `closeSettings` | `launchParams.initialPath` spawns sibling windows; Settings buttons call `spawnWindow` before `closeSettings`. |
| `shell.getPlatformCapabilities` / `getVaultSnapshot` / `getOpenWindows` / `getFocusedWindowId` | Async RPCs (`os` checked alongside `platform`). |
| `shell.openExternalLink("local_path", ...)` | Spawns with `launchParams: { kind: "local_path", label, target }` or delivers host-only `"shell:open-link"` to existing window (unforgeable via `shell.emit`). |
| `shell.emit("${pluginId}:fs-mutated", ...)` | Refreshes sibling windows after local mutations (MUST append `.catch(() => {})` over `plugin-bridge/1`). |

### 4.2 Per-Window Host Handle (`windowContext.windowShell`, 19 Methods)

Mounted Tile Windows receive `{ container, launchParams, restoredState, signal, windowId, windowShell, workspaceId }`:

- `registerDrawerView("left" | "right" | "bottom", spec)`: Mounts `files-places` (Left) and `files-inspector` (Right).
- `registerStateProvider({ autoRestore?, capture, resetToDefault?, restore, version })`: Registers per-window state
  under `__stratomiconWindowStates[windowId]` (`<= 64 KiB` UTF-8 JSON per plugin, depth `<= 16`), returning a disposer
  with `.dispose()` and `.markDirty()`.
- `setTitle` / `setSubtitle` / `setHeaderBadge` / `setHeaderActions`: Host-deduplicated chrome updates (plugin keeps
  once-per-mount `headerActionsBound` rejection rollback).
- `startDrag(pointerEvent, spec)` & `registerDropTarget(spec)`: `STRAT-PLUGIN-024` cross-window DnD across isolated
  iframes and `app-docs` (`stratomicon/vault-files`, `stratomicon/system-fs-entries`, or dual offers for regular
  in-vault Desktop entries; `onDragOver`/`onDrop` use iframe CSS `{ localX, localY }`).
- `onExternalFileDrop(handler)`: Receives desktop Tauri file drop events (`{ clientX, clientY, paths }`).
- `onCaptureCloseState(handler)`: Captures close state (`<= 64 KiB` over `plugin-bridge/1`) returned as `restoredState`
  on window/layout Undo.
- `registerClipboardTarget(spec)`: `STRAT-PLUGIN-025` target (`onCopy`/`onCut` require `clipboard:write`;
  `onPaste`/`onProbe` require `clipboard:read`).

### 4.3 Unified Shell Clipboard (`STRAT-PLUGIN-025`, `context.shell.clipboard`)

Frozen service: `getInfo`, `getCutState`, `onCutStateChange`, `write`, `read`, `clear`, `consumeCut`, `paste`,
`resolvePasteMenu`, `resolvePasteMenuSync`, `registerAction`, `executeAction`, `syncFromOs`.

- **Permission & isolation:** `getInfo()` returns metadata only (`samePluginMeta` only on `read()`).
  `write`/`clear`/`consumeCut`/`shell.copyText` require `clipboard:write`; `read`/`paste`/`resolvePasteMenu`/
  `executeAction` require `clipboard:read`. External `registerAction` caps at `16` per plugin across frames and
  isolates callers to their own `pluginId`.
- **Canonical MIME payloads & OS sync (`>= 0.36.0`):**
  - `stratomicon/system-fs-entries`: `{ entries: [{ isDir, mimeType, name, path }] }`; mirrors to OS file clipboard
    (`write_clipboard_files`, `CF_HDROP`/`text/uri-list`, `1..=256` paths, `toOsText()` fallback) and reads OS file
    lists (`arboard 3.7.0`). SHA-256 self-write fingerprinting (`os-files-v1`/`os-text-v1`) suppresses focus-poll
    overwrites to preserve `effect: "cut"`.
  - `stratomicon/vault-files`: `{ entries: [{ displayName, entityId, kind, relativePath }] }` (dual-offered for regular
    in-vault Desktop entries).
  - `stratomicon/nom-entities`: `{ entities }` for Vault entities; `text/plain`: newline-joined paths (`<= 262,144`).
- **Cut lifecycle:** Host tracks bounded `cutKeys` (`<= 256` keys, `<= 256` B each), exposes `getCutState()` /
  `onCutStateChange()` (`clipboard:cut-changed`), emits `clipboard:changed`, and delivers source-scoped
  `clipboard:consumed` on `{ accepted: true, consumeCut: true }`.

### 4.4 Per-Window Workspace State (`windowShell.registerStateProvider` & `context.state`)

- Governed by **Settings -> Appearance -> Restore workspace state** (`context.state.isEnabled()`) and **Reset saved
  state**.
- Persists to `<app_local_data_dir>/vaults/<vault_id>/workspace_state.json` (`<= 64 KiB` UTF-8 JSON, max depth `16`)
  under `__stratomiconWindowStates[windowId]`. Each `files-browser` window registers its own `version: 2` provider;
  `files-settings` never calls `registerStateProvider`, `save`, or `markDirty`.

## 5. Shared UI Kit Integration (`stratomicon-ui` / `context.ui`, 7 Namespaces)

Stratomicon serves `frontend/stratomicon-ui/stratomicon-ui.css` and injects deeply frozen 7-namespace `context.ui`
(`version: "1.0.0"`, [ADR 0003](../decisions/0003-host-provided-stratomicon-ui.md),
[ADR 0004](../decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md)):

| Module (`frontend/stratomicon-ui/`) | `context.ui` Namespace | Shared Responsibility |
| :--- | :--- | :--- |
| `components.js` | `context.ui.components` | Safe-DOM `STRAT-UI` widgets (`createSurface`, `createCard`, `createButton`, `createIconButton`, `createInput`, `createSelect`, `createToggle`, `createBanner`, `createEmptyState`, `createProgressBar`). |
| `dom_helpers.js`, `lifecycle_helpers.js` | `context.ui.dom` | Safe DOM factories, `composeClasses`, SVG icons (`stroke-width: 1.8`), `<kbd>` badges, editable/rect helpers, `createDisposableScope`, `observeTileVisibility`. |
| `theme_helpers.js` | `context.ui.theme` | Frozen Tier 2 `UI_TOKENS`, `UI_Z_INDEX` ceilings, live theme readers, validated `createStyleScope`. |
| `selection_engine.js` | `context.ui.selection` | Multi-select state machine (`Click`, `Shift`, `Ctrl`, `Ctrl+Space`, `Ctrl+A`, ordered `getSelectedIds`, cursor, marquee). |
| `pointer_drag.js` | `context.ui.pointerDrag` | Pointer-capture drag controller (ghost, `enableCopyMode`, `sourceZone`, edge auto-scroll, Escape cancel, click suppress). |
| `overlay_service.js` | `context.ui.overlays` | Safe-DOM Dialog / Prompt / Confirm / Choice (`{ actionId, applyToAll }`) / Popover / Custom Modal / Shortcuts Modal with focus trap. |
| `shortcut_manager.js` | `context.ui.shortcuts` | Guarded keyboard dispatcher (`guardOverlays`, `ignoreWhenHidden`), `buildShortcutSections`, keycap formatter. |

`splitWorkspace` was removed in `0.4.0`; Files owns single-view history (`ui/domain/file_browser_workspace.js`), `024`
DnD (`ui/shell/file_browser_transfer_drag.js`), `023` host menus (`shell.openContextMenu`), and a lazy fallback menu
(`ui/views/file_browser_context_menu.js`).
