# Stratomicon Host API and Tile App Shell Reference (`STRAT-PLUGIN 0.5.0`)

This document specifies the desktop filesystem host capabilities, Tile App Shell window/drawer APIs, external iframe sandbox (`plugin-bridge/1`), and shared 7-namespace UI kit consumed by `stratomicon-files` under Stratomicon `STRAT-PLUGIN 0.5.0`.

> [!NOTE]
> `stratomicon-files` (`0.21.0`) declares `plugin_spec 0.5.0`, per-slot entrypoints (`ui/entries/files_window_entry.js`, `ui/entries/files_settings_entry.js`), clipboard permissions (`clipboard:read`, `clipboard:write`), and four desktop host permissions (`system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`). Before the user approves desktop host permissions in **Settings -> Plugins**, Stratomicon omits unapproved `context.systemFs` methods and `ui/adapters/fs_adapter.js` operates in Vault mode (`ui/adapters/fs_adapter_vault.js`). Once approved, Stratomicon live-reloads the plugin with full desktop System-FS capabilities.

## 1. Scope and Design Goals

1. **Target desktop platforms:** Windows and Linux (via Tauri desktop host and `stratomicon-core`). Mobile platforms remain out of scope for system filesystem browsing.
2. **Host-mediated security and iframe isolation:** External plugins (`origin external`) execute each `window` and `settings` slot inside an isolated `<iframe sandbox="allow-scripts">` communicating with the host over `MessageChannel` (`plugin-bridge/1`). Zero WASM host imports, zero direct `fetch()`/`window.__TAURI__` access.
3. **Reuse `stratomicon-library`:** All path safety checks, MIME detection, UTC timestamp formatting, and identifier validation in host commands reuse `crates/stratomicon-library`.
4. **Capability discovery:** Every desktop host extension and Vault capability is probed asynchronously at runtime so unapproved or partial-permission hosts operate cleanly.

## 2. Manifest Permissions and Trust Policy (`STRAT-PLUGIN 0.5.0`)

Desktop-scoped capabilities declared in `plugin.nom`:

| Permission | Origin | Risk Level | Approval Requirement | Unlocks |
| :--- | :--- | :--- | :--- | :--- |
| `clipboard:read` | Core or External | `Medium` / `High` | Declared in `plugin.nom` and approved in Settings -> Plugins (hash-pinned for external plugins) | Read payloads from Stratomicon's unified Shell clipboard (`shell.clipboard.read`, `windowShell.registerClipboardTarget` `onPaste`/`onProbe`), including native OS file lists and cross-window payloads. |
| `clipboard:write` | Core or External | `Medium` / `High` | Declared in `plugin.nom` and approved in Settings -> Plugins (hash-pinned for external plugins) | Write structured items to Stratomicon's unified Shell clipboard (`shell.clipboard.write`, `shell.clipboard.clear`, `windowShell.registerClipboardTarget` `onCopy`/`onCut`) and copy plain text via `shell.copyText`. |
| `system_fs:read` | Core or External | `High` | Explicit user approval in Settings -> Plugins (hash-pinned to `packageSha256`) | Read OS directory listings, file metadata, system places/drives, recent files, and directory watch events outside the active vault. |
| `system_fs:write` | Core or External | `High` | Explicit user approval (implies `system_fs:read` confirmation) | Create folders/files, rename, move, recursive copy/duplicate, compress/extract, permanent delete, and POSIX executable bit (`chmod +x` on Linux). |
| `system_fs:trash` | Core or External | `High` | Explicit user approval | Move items to OS Trash / Windows Recycle Bin, list Trash entries, restore from Trash, and empty Trash. |
| `os:launch` | Core or External | `High` | Explicit user approval | Query OS registered applications for a file/MIME (`Open With`), launch a file with a chosen application, and open a configured system terminal in a directory. |

**Security invariants:**
- Never grant `system_fs:*` or `os:launch` automatically when `plugins.allow_external` is enabled; require an explicit per-plugin approval button pinned to `packageSha256`.
- Over external `plugin-bridge/1` (`frontend/plugin-host/iframe_rpc_system_fs.js`), `systemFs.openWithApp` and `systemFs.openTerminal` additionally require active interactive focus (`isAuthorizedInteractive()`) AND active `navigator.userActivation.isActive`; destructive mutations (`systemFs.deletePermanently`, `systemFs.emptyTrash`, `systemFs.setExecutable`) require active interactive focus (`isAuthorizedInteractive()`).
- Reject NUL bytes, C0/C1/DEL control characters, and Unicode BiDi overrides on every path and filename argument.
- Never silently follow symlinks during recursive copy, recursive delete, or compress; report symlink status explicitly and act on the link itself.
- Bound directory listings (`MAX_DIR_ENTRIES = 10_000`) and emit cancelable job IDs for long-running copy/move/delete/compress/search tasks.

## 3. Desktop System Filesystem Host API (`context.systemFs`)

Stratomicon exposes a frozen `context.systemFs` API (proxied over `plugin-bridge/1` for external iframes) to active plugins holding matching approved permissions.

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
| `listPlaces()` | `system_fs:read` | Returns `SystemPlaceEntry[]`: home directory (`~`), XDG / Windows Known Folders, and Windows drives / Linux mounts. |
| `listDirectory(path, { includeHidden? })` | `system_fs:read` | Lists immediate children of `path` with full `stat` metadata (`createdAtMs`, `modifiedAtMs`, `permissionsText`, `childCount` bounded). |
| `statPath(path)` | `system_fs:read` | Returns `SystemFsEntry` metadata for one path. |
| `searchDirectory(rootPath, { query, extensions?, includeHidden?, maxResults?, jobId? })` | `system_fs:read` | Bounded recursive search supporting name substring and extension filter (`ext:jpg,png`). Cancelable via `cancelJob(jobId)`. |
| `listRecents({ limit? })` | `system_fs:read` | Reads OS recent files bounded to `<= 200` items. |
| `createDirectory(parentPath, name)` | `system_fs:write` | Creates a single child directory; rejects separators, traversal, and collisions. |
| `createFile(parentPath, name)` | `system_fs:write` | Creates a new empty file without overwriting existing entries. |
| `renameEntry(path, newName)` | `system_fs:write` | Renames a file or folder in place. |
| `moveEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Moves files and folders across directories (drag-and-drop, cut/paste). Returns per-item outcome list for Undo. |
| `copyEntries(sourcePaths, targetDir, { conflictPolicy?, jobId? })` | `system_fs:write` | Recursively copies files and folders (`Ctrl+C`/`Ctrl+V`, `Ctrl`-drag). `conflictPolicy`: `"fail" \| "rename" \| "overwrite" \| "skip"`. |
| `deletePermanently(paths, { jobId? })` | `system_fs:write` | Permanently removes files or folders after explicit user confirmation (`Shift+Delete`). |
| `compressEntries(paths, targetArchivePath, { format?, jobId? })` | `system_fs:write` | Creates a `.zip` or `.tar.gz` archive from selected entries. |
| `setExecutable(path, executable)` | `system_fs:write` | Toggles POSIX `+x` mode bits on Linux. |
| `trashEntries(paths)` | `system_fs:trash` | Moves entries to OS Trash / Windows Recycle Bin (`Delete`). |
| `listTrash()` | `system_fs:trash` | Returns `SystemTrashEntry[]` for the `Trash` view. |
| `restoreTrashEntries(ids)` | `system_fs:trash` | Restores selected items from OS Trash to their original paths. |
| `emptyTrash()` | `system_fs:trash` | Permanently empties OS Trash after explicit confirmation. |
| `listOpenWithApps(path)` | `os:launch` | Returns `SystemAppInfo[]` registered for the file's MIME/extension. |
| `openWithApp(path, appId)` | `os:launch` | Launches `path` with the selected application (or system default when `appId` is `null`). |
| `openTerminal(directoryPath)` | `os:launch` | Launches the user's preferred terminal emulator with `cwd = directoryPath`. |
| `watchDirectory(path)` / `unwatchDirectory(watchId)` | `system_fs:read` | Watches an active tab directory and emits `core:fs:changed` (`{ watchId, path, changeKind }`). |
| `cancelJob(jobId)` | `system_fs:read` | Cancels an in-flight copy, move, delete, compress, or recursive search job (`Escape`). |

### 3.3 Vault API Surface (`STRAT-PLUGIN 0.5.0` / `plugin-bridge/1`)

- `VaultFileEntry` exposes `createdAtMs`, `modifiedAtMs`, `isHidden`, `isSidecar`, `mimeType`, `entityId`, and `entityDirective` (`stratomicon-files` renders non-dot `isSidecar` `.xmp` files normally in Vault listings).
- `context.files` (`file:write`) exposes `createRawTextFile(relativePath, content)`, `saveRawTextFile(relativePath, content)`, `deleteVaultFile(relativePath)`, `deleteFolder(relativePath, { recursive })`, `copyVaultFile(source, target)`, `copyFolder(sourceRelativePath, targetRelativePath)`, and `moveFolder(oldRelativePath, newRelativePath)`. `ui/adapters/fs_adapter_vault_ops.js` prefers `createRawTextFile` before `saveRawTextFile` and uses `copyFolder` for recursive Vault folder copies (with `self_target` guard and conflict policies).
- `context.shell.openVaultFile(relativePath, options)` opens Vault files inside Stratomicon honoring `Settings -> File handling` (used in Vault mode and as fallback for non-symlink, non-dotfile in-vault desktop paths on older hosts without `openSystemFile`), forwarding `{ mimeType?, siblings? }` with the caller's visible sorted/filtered category-matched sibling paths (validated and bounded around the opened file within `4096` items and `512 KiB` UTF-8); `context.transport.openFileExternally(relativePath)` supports the secondary Vault `Open externally` context menu item.
- `context.shell.openSystemFile(absolutePath, options)` routes non-symlink desktop files through Stratomicon's authoritative `Settings -> File handling` classifier (delegating in-vault files to `openVaultFile`, minting single-file capability grants for out-of-vault plugin handlers such as `Images`, or returning `false` for unhandled/excluded paths so `ui/adapters/fs_adapter.js` falls back cleanly to `context.systemFs.openWithApp(path, null)`), forwarding bounded visible sorted/filtered `options.siblings` projected into vault-relative paths for in-vault opens and validated out-of-vault absolute paths for external opens. Symlinks bypass `shell.openSystemFile` and launch directly via `context.systemFs.openWithApp`.
- `context.transport.kind === "plugin-bridge/1"` delivers Core reactive events over the bridge (`canWatch: true`), while `revealFileInExplorer` is omitted in the external bridge (`canReveal` is gated strictly on `typeof transport?.revealFileInExplorer === "function"`).
- Reactive Core events include `core:file:*`, `core:folder:*`, `core:entity:*`, `core:document:*`, `core:fs:changed`, `core:index:rebuilt`, `core:vault:opened`, `core:vault:closed`, `core:settings:changed`, `core:plugins:changed`, and `core:resync`.

### 3.4 Central Thumbnails (`context.thumbnails`) and Tier B Previews (`context.previews`)

Stratomicon provides a host-mediated central thumbnail and non-visual preview pipeline (`plugin-bridge/1` RPCs `thumbnails.request` and `previews.inspect`; zero additional manifest permissions beyond `file:read` for vault targets and approved `system_fs:read` for desktop targets):

- **`context.thumbnails.createPool({ maxConcurrent?, maxEntries? })`, `context.thumbnails.request(...)`, and `context.thumbnails.trimMemory()`:**
  - `createPool({ maxConcurrent, maxEntries })`: Host-managed bounded concurrency (`1..=8`, Files uses `4`), priority queue (`"high"` / `"low"`), singleflight deduplication, ref-counted LRU cache (`16..=512`, Files uses `96`) with deterministic `handle.release()` Blob revocation, `prefetch()`, `bindImage()`, `getStats()`, `trimMemory()`, and `dispose()` wired into `memory:trim` diagnostics.
  - `target`: `{ kind: "vault", relativePath }` or `{ kind: "system", path }`.
  - `size`: `"sm"` (`64px`), `"md"` (`256px`), `"lg"` (`512px`), or `"xl"` (`1024px`).
  - `preserveAnimation`: Requests bounded native animated raster passthrough (`GIF`/`WebP`/`APNG`, `<= 8 MiB`) when `true`; `false` renders a static first frame.
  - `cacheBustToken`: Optional finite number or bounded string forwarded across both direct and sandboxed `plugin-bridge/1` requests (`ui/views/file_browser_thumbnail_bindings.js` forwards entry size/mtime revision tokens).
  - `trimMemory()`: Per-context host helper that trims active managed `bindImage` handles and pools for the calling plugin without affecting sibling plugins; called defensively alongside `ui/ops/file_browser_thumbnails.js` scope trimming.
  - Returns `{ status: "ready", url, width, height, sourceWidth, sourceHeight, contentType, animated, cacheHit, etag, providerId, release() }` (sandbox materializes a local `blob:` or `data:` URL; caller MUST invoke `release()` to revoke `blob:` URLs) or `{ status: "unsupported", animated, mimeType }`.
  - Operational errors reject with a structured `error.code` (`thumbnail_timeout`, `thumbnail_os_backend_failed`, `thumbnail_not_found`, `thumbnail_permission_denied`, `thumbnail_invalid_path`, `thumbnail_file_too_large`, etc.); teardown errors (`aborted`, `plugin_unloaded`) stay non-diagnostic. Plugins MUST NOT silently fall back to reading raw file bytes.
- **`context.previews.inspect({ target })`:**
  - Returns `FilePreview`: `{ animated, coverRelativePath, excerptLines, fileName, height, kind, metadata: [{ key, label, value }], mimeType, sizeBytes, thumbnailSupported, title, width }`, where `kind` is `"archive" | "audio" | "binary" | "document" | "folder" | "image" | "pdf" | "text" | "video"` and `excerptLines` carries up to `16` text/document lines or up to `20` sorted sample names for `archive`/`folder` previews.
  - `ui/ops/file_browser_thumbnails.js` delegates thumbnail pooling to `context.thumbnails.createPool`, maintains the `64`-entry Tier B preview cache (`ui/ops/file_browser_preview_cache.js`), enforces plugin-side path/URL safety guards and operational error caching, and manages shared post-mount `IntersectionObserver` view bindings.

## 4. Tile App Shell APIs (`STRAT-PLUGIN 0.5.0`)

### 4.1 Window, Settings, Settings Watch, and Command Registrations (`context.shell`, `context.settings`)

- `shell.mountWindowSlot(slotId, mountOrOptions)` mounts `files-browser` directly from manifest metadata (`plugin.nom` `ui_slot slot-window`, replacing removed `shell.registerWindowType`).
- `shell.registerSettingsSection(spec)` registers `files-settings` mounted in its own isolated Settings iframe (`ui/entries/files_settings_entry.js`).
- `context.settings` (`get`, `getAll`, `set`, `setBatch`, `remove`, `watch`, gated by `settings:read` / `settings:write`) persists `stratomicon-files` preferences in the `device` storage bucket (`config_section` `storage_bucket device`). `context.settings.watch(callback)` watches plugin settings updates over `core:settings:changed` and `core:resync` with microtask coalescing, monotonic generation/vault-epoch guards, and frozen entry maps delivered directly to explorer windows and the Settings surface.
- `shell.watchVault(options, callback)` coalesces vault file, folder, index, sync (`core:sync:completed`), resync, and vault open/close lifecycle events into frozen typed batches (`delta`, `full`, `vault_opened`, `vault_closed`) with `vaultEpoch` staleness filtering; `ui/shell/file_browser_shell_events.js` combines `shell.watchVault` with direct `shell.on` subscriptions only for supplemental non-vault topics (`core:fs:changed`, `core:plugins:changed`, `core:folder:created`, `core:document:*`, `core:entity:*`).
- `shell.registerCommand(spec)` exposes host-routed Command Palette actions (`new-window` with `routing: "spawn_or_focus"`, plus `new-folder`, `new-file`, `cycle-view-mode`, `toggle-hidden`, `open-shortcuts` with `routing: "focused_window"`, all passing `windowTypeId: "stratomicon-files:files-browser"`). Stratomicon deduplicates sibling iframe holders and routes directly to the focused/MRU window without plugin event gossip.
- `shell.registerAction(spec)` (`STRAT-PLUGIN-023`) registers host-routed contextual action `open-in-files` (`Open in Files`, `contexts: ["vault-file", "vault-folder", "nom-entity"]`, `menuGroup: "navigation"`, `menuOrder: 40`, `routing: "spawn_or_focus"`, `windowTypeId: "stratomicon-files:files-browser"`) so foreign surfaces such as `app-docs` can open and select a vault file or folder directly in Files.
- `shell.openContextMenu(spec)` (`STRAT-PLUGIN-023`) opens Stratomicon's Tier 4 host context menu (classic cascading menu, Kando-style radial pie menu, marking mode, `Shift+Right-Click` classic fallback, host auto-budgeting, and cross-plugin contributions) over `plugin-bridge/1` with host-translated coordinates and a single plain `context` object (`vault-file`/`vault-folder` for in-vault single entries `<= 128` chars, `stratomicon-files:*` otherwise), while Files caps `Open with >` at `8` apps overflowing to `"More apps in Details..."`. Older hosts without `shell.openContextMenu` fall back lazily to `ui/views/file_browser_context_menu.js`.
- `shell.notify(message, tone)` emits Shell notifications paired with the plugin's in-window `.sf-status-bar`.
- `shell.getPlatformCapabilities()`, `shell.getVaultSnapshot()`, `shell.getOpenWindows()`, and `shell.getFocusedWindowId()` are awaited asynchronously (`os` field checked alongside `platform`).
- `shell.spawnWindow(typeId, options)` supports `launchParams.initialPath` for `Open in new window` and pairs with `shell.closeSettings()` for the Settings card launcher button (`spawnWindow` runs first while `files-settings` is still authorized, then `closeSettings`).
- Authoritative `link_handler` routing (`shell.openExternalLink("local_path", target, options)`): when `stratomicon-files` is the effective `local_path` handler in **Settings -> File handling**, Stratomicon spawns a `files-browser` window with `launchParams: { kind: "local_path", label, target }` or focuses an existing `files-browser` window and delivers `{ kind, label, newWindow, target, windowId }` over host-only `"shell:open-link"` (external iframes cannot forge `"shell:open-link"` via `shell.emit`).
- `shell.emit("${pluginId}:fs-mutated", payload)` notifies sibling Files windows to refresh after local filesystem mutations (wrapped with `.catch(() => {})` because external `plugin-bridge/1` `shell.emit` returns a Promise).

### 4.2 Per-Window Host Handle (`windowContext.windowShell`, 19 Methods)

Mounted Tile Windows receive `{ container, launchParams, restoredState, signal, windowId, windowShell, workspaceId }`:
- `windowShell.registerDrawerView("left" | "right" | "bottom", spec)` mounts opt-in window drawers (`files-places` Left drawer with sticky footer, `files-inspector` Right drawer).
- `windowShell.registerStateProvider({ autoRestore?, capture, resetToDefault?, restore, version })` registers per-window workspace persistence stored under `plugins["stratomicon-files"].data.__stratomiconWindowStates[windowId]` (`<= 64 KiB` UTF-8 JSON per plugin), returning a callable disposer with `.dispose()` and `.markDirty()`.
- `windowShell.setTitle` (active folder or view name reflected in the Fast Window Switcher and top-bar switcher pill), `setSubtitle` (full parent-qualified path when distinct from the title), `setHeaderBadge`, and `setHeaderActions` update Tile Window chrome with built-in host deduplication (`ui/shell/file_browser_shell_surfaces.js` retains once-per-mount `headerActionsBound` rejection rollback).
- `windowShell.startDrag(pointerEvent, spec)` and `windowShell.registerDropTarget(spec)` implement host-brokered `STRAT-PLUGIN-024` cross-window drag and drop across isolated plugin iframes and Core windows (`app-docs`):
  - `stratomicon/vault-files`: Vault-relative `{ entries: [{ displayName, entityId, kind, relativePath }] }` payloads exchanged bidirectionally between `stratomicon-files` and `app-docs`.
  - `stratomicon/system-fs-entries`: Desktop absolute `{ entries: [{ isDir, name, path }] }` payloads exchanged across Desktop System-FS `stratomicon-files` windows.
  - Non-symlink Desktop entries residing inside the active vault emit both `stratomicon/system-fs-entries` and `stratomicon/vault-files` so drops into `app-docs` work seamlessly.
  - `onDragOver(offer, point)` receives `{ localX, localY }` in the iframe's CSS viewport coordinate space (shared by the pane and its mounted Left/Right drawers) and returns `{ accepted, effect, label }`; `onDrop(transfer, point)` receives `{ ...offer, effect, payload }` and returns `{ accepted, effect }`.
- `windowShell.onExternalFileDrop(handler)` receives desktop Tauri file drop events (`{ clientX, clientY, paths }`).
- `windowShell.onCaptureCloseState(handler)` captures serializable per-window close state (`<= 64 KiB`, bridged over `plugin-bridge/1` via `windowShell.setCaptureCloseStateActive` and `host:capture-close-state` -> `sandbox:capture-close-state-result`) returned back as `windowContext.restoredState` on Tile Shell window Undo and layout-preset Undo.
- `windowShell.registerClipboardTarget(spec)` integrates the window into Stratomicon's `STRAT-PLUGIN-025` unified Shell clipboard (`onCopy`, `onCut`, `onPaste`, `onProbe`, `getCapabilities`). Over external `plugin-bridge/1`, `onCopy`/`onCut` require approved `clipboard:write` and `onPaste`/`onProbe` require approved `clipboard:read`.

### 4.3 Unified Shell Clipboard (`STRAT-PLUGIN-025`, `context.shell.clipboard`)

Stratomicon exposes a frozen `context.shell.clipboard` service (`getInfo`, `getCutState`, `onCutStateChange`, `write`, `read`, `clear`, `consumeCut`, `paste`, `resolvePasteMenu`, `resolvePasteMenuSync`, `registerAction`, `executeAction`, `syncFromOs`) backed by a single host clipboard model synchronized with the OS clipboard:
- **Permission gating and external isolation:** `getInfo()` returns a metadata-only `ClipboardInfo` snapshot (`id`, `revision`, `hasContent`, `effect`, `types`, `hints`, `itemCount`, `preview`, `sourceOrigin`, `sourcePluginId`, `sourceWindowId`, `createdAtMs`) without exposing payload contents (`samePluginMeta` is exposed only on `ClipboardReadResult` returned by `read()`). `write()`, `clear()`, and `consumeCut()` require approved `clipboard:write`; `read()`, `paste()`, `resolvePasteMenu()`, and `executeAction()` require approved `clipboard:read`. `shell.copyText(text)` also enforces `clipboard:write` on Stratomicon `>= 0.34.0`. External `registerAction` enforces the `16`-action cap across all frames of the same plugin (`sharedClipboardActionState`) and isolates external `resolvePasteMenu*`/`executeAction`/`paste` callers strictly to their own `pluginId` with sanitized `surfaceContext`.
- **Canonical representations and OS synchronization (`stratomicon-app >= 0.36.0`):**
  - `stratomicon/system-fs-entries`: `{ entries: [{ isDir, mimeType, name, path }] }` exchanged across Desktop System-FS Files windows, mapped from OS file-list clipboard reads (`arboard 3.7.0`), and written back to the native OS file clipboard (`write_clipboard_files`, `CF_HDROP` on Windows and `text/uri-list` on Linux X11/Wayland, `1..=256` validated existing local paths) via `SystemFsEntriesClipboardData.toOsFiles()` so files copied in Files paste directly into external OS file managers. When native file-list writing is unavailable or fails, the host falls back to `toOsText()` (`write_clipboard_text`).
  - **Self-write suppression:** After any OS clipboard write (`write_clipboard_files` or `write_clipboard_text`), the host records `read_clipboard_fingerprint` (`os-files-v1` / `os-text-v1` SHA-256) and awaits in-flight OS writes during `syncFromOs()` so focus polls suppress self-write overwrites and preserve internal `effect: "cut"` and dual representations.
  - `stratomicon/vault-files`: `{ entries: [{ displayName, entityId, kind, relativePath }] }` exchanged bidirectionally between `stratomicon-files` and `app-docs` (offered alongside `stratomicon/system-fs-entries` when all cut/copied Desktop entries are regular non-symlink, non-dotfile paths inside the active vault).
  - `stratomicon/nom-entities`: `{ entities }` emitted alongside `stratomicon/vault-files` for entity-backed Vault files.
  - `text/plain`: newline-joined paths (`<= 262,144` chars) written alongside structured file representations for external text paste targets.
- **Cut lifecycle and events:** Host tracks bounded `cutKeys` (`<= 256` keys, `<= 256` UTF-8 bytes each) attached to `write({ effect: "cut", cutKeys, ... })`, exposes passive `getCutState()` / `onCutStateChange()` (backed by `clipboard:cut-changed`), broadcasts `clipboard:changed` on clipboard updates, and delivers source-scoped `clipboard:consumed` when another window completes a cut transfer with `{ accepted: true, consumeCut: true }`. `stratomicon-files` renders sibling `.sf-item-cut` dimming from host cut state without plugin event gossip.

### 4.4 Per-Window Workspace Session State (`windowShell.registerStateProvider` & `context.state`)

Stratomicon persists per-window state registered via `windowShell.registerStateProvider` (and exposes `context.state.isEnabled()` governed by **Settings -> Appearance -> Restore workspace state** (`app.restore_workspace_state`) and **Reset saved state**):
- External plugin entries persist in `<app_local_data_dir>/vaults/<vault_id>/workspace_state.json`, bounded to `64 KiB` UTF-8 JSON and max depth `16` per plugin, packed per open window under `__stratomiconWindowStates[windowId]`.
- Each mounted `files-browser` window registers its own `version: 2` provider (`{ mode, window }`); the isolated `files-settings` iframe never calls `registerStateProvider`, `save`, or `markDirty`.

## 5. Shared UI Kit Integration (`stratomicon-ui` / `context.ui`, 7 Namespaces)

Stratomicon serves `frontend/stratomicon-ui/stratomicon-ui.css` and injects a deeply frozen 7-namespace `context.ui` (`version: "1.0.0"`) into both direct and iframe-sandboxed plugins (see [ADR 0003](../decisions/0003-host-provided-stratomicon-ui.md) and [ADR 0004](../decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md)):

| Module (`frontend/stratomicon-ui/`) | `context.ui` Namespace | Shared Responsibility |
| :--- | :--- | :--- |
| `components.js` | `context.ui.components` | Composable safe-DOM `STRAT-UI` widgets (`createSurface`, `createCard`, `createButton`, `createIconButton`, `createInput`, `createSelect`, `createToggle`, `createBanner`, `createEmptyState`, etc.). |
| `dom_helpers.js`, `lifecycle_helpers.js` | `context.ui.dom` | Safe DOM factories, class composition (`composeClasses`), child mounting, SVG namespace builder (`stroke-width: 1.8`), `<kbd>` badges, editable-target check, bounding-rect helper, deterministic `createDisposableScope`, and hidden-tile `observeTileVisibility` trim/restore helper. |
| `theme_helpers.js` | `context.ui.theme` | Frozen Tier 2 `UI_TOKENS`, `UI_Z_INDEX` ceilings, live computed theme readers, and validated plugin scoping (`createStyleScope`). |
| `selection_engine.js` | `context.ui.selection` | Multi-select state machine (`Click`, `Shift+Click`, `Ctrl+Click`, `Ctrl+Space`, `Ctrl+A`, ordered `getSelectedIds`, cursor move, marquee hit-test). |
| `pointer_drag.js` | `context.ui.pointerDrag` | Pointer-capture drag controller with multi-item ghost, opt-in `enableCopyMode` Move vs `Ctrl`-Copy mode, `sourceZone`, edge auto-scroll, Escape cancel, and click suppression. |
| `overlay_service.js` | `context.ui.overlays` | Safe-DOM Dialog / Prompt / Confirm / Choice (`{ actionId, applyToAll }`) / Popover (`onClose`, scroll/resize repositioning) / Shortcuts Modal service with capture-phase `Escape`/`Tab` focus trapping and focus restoration. |
| `shortcut_manager.js` | `context.ui.shortcuts` | Guarded keyboard dispatcher, section catalog builder (`buildShortcutSections`, `getSections`), and keycap formatter. |

`splitWorkspace` was removed from Stratomicon's `context.ui` in `0.4.0`; `stratomicon-files` uses single-view multi-window navigation in `ui/domain/file_browser_workspace.js`, `STRAT-PLUGIN-024` cross-window drag and drop in `ui/shell/file_browser_transfer_drag.js`, `STRAT-PLUGIN-023` host-brokered context menus (`shell.openContextMenu`) + Action Registry (`shell.registerAction`), and a lazy in-iframe fallback context menu in `ui/views/file_browser_context_menu.js`.
