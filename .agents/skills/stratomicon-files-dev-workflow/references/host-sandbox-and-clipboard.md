# Host Sandbox, File Handling, Clipboard, and Context-Menu Traps

Load when editing `ui/entries/*.js`, `ui/stratomicon-files.js`, `plugin-bridge/1` integration,
`STRAT-PLUGIN-023`/`024`/`025`, File handling, thumbnail restore, CSS alignment, or
`tests/shell_iframe_sandbox.test.mjs`. Full host API specs live in
`docs/specs/stratomicon-host-api-extensions.md`; retired host/CSS tokens are enforced by
`scripts/check-rules.py` and `strat-plugin check .`.

## 1. Post-Host-Change & Activation Traps
After Stratomicon Core updates, inspect `git -C ../stratomicon show <commit>` read-only:
- **RPC ordering & `userActivation`:** Call `shell.spawnWindow` before `shell.closeSettings` so
  `isAuthorizedInteractive()` holds. Avoid extra pre-launch `await` RPCs before `shell.openSystemFile`,
  `systemFs.openWithApp`, and `systemFs.openTerminal` (`iframe_rpc_system_fs.js` requires active focus
  + `navigator.userActivation.isActive`; destructive `deletePermanently`/`emptyTrash`/`setExecutable`
  require active focus). Host reverse-RPC callbacks (e.g. `shell.clipboard.registerAction`) re-verify
  plugin active status and live permissions at invocation time (fail closed on runtime revocation).
- **`plugin-bridge/1` async safety:** Skip sibling `shell.emit(...)` if `parentSignal.aborted`, wrap
  every `shell.emit(...)` in `Promise.resolve(...).catch(() => {})`, and keep per-window overrides
  (`viewMode`) local rather than mutating device-scoped `context.settings`.
- **Error-toast traps:** Skip `Settings -> File handling` routing for symlinks and dot-prefixed vault
  segments so Stratomicon does not emit `SystemFsInvalidPath` or `PathExcluded` toasts.
- **SDK type parity:** Sync `types/stratomicon-plugin-sdk.d.ts` from
  `../stratomicon/sdk/types/stratomicon-plugin-sdk.d.ts` (drift checked by `scripts/check-rules.py`);
  keep plugin-local typedefs in `types/stratomicon-files-local.d.ts`.

## 2. `IframeSandbox` & Dev SDK Test Traps
Applies to `tests/shell_iframe_sandbox.test.mjs` and `tests/architecture_optimization.test.mjs`:
- Load live manifest via `loadPluginDescriptorFromDir(REPOSITORY_ROOT, { approvedHostPermissions })`
  and `createPluginTestHost` (`STRATOMICON_SDK_DIR` / `../stratomicon/sdk/plugin-test-host/index.mjs`);
  resolve per-slot entries (`files_window_entry.js`, `files_settings_entry.js`) via
  `resolveModule(initPayload)`. Test host reads `vault_epoch` from `baseTransport.getRuntimeStatus()`.
- Stubs use `shell.mountWindowSlot(...)` (never `registerWindowType`), IDs are `<pluginId>:<slotId>`,
  and frame surfaces live on `sandbox.frames.at(-1).surface`.
- Set `clientWidth`/`clientHeight` and `getBoundingClientRect` on `#tile-stage` before spawning
  tiled windows or `STRAT-PLUGIN-024` hit-tests (`ui/shell/file_browser_transfer_hit_test.js`);
  Left/Right drawers share the pane's `localX`/`localY` CSS viewport coordinates.
- Mock `baseTransport.pluginMoveVaultFile(pluginId, oldPath, newPath)` for Vault moves; verify
  `STRAT-PLUGIN-025` clipboard + `getCutState()`/`onCutStateChange()`; call
  `await settleSandboxMessages(...)` between `shell.dispose()` and `sandbox.dispose()`, and assert
  positive multi-hop async RPC completions with `waitForCondition` rather than a single settle pass.
- `MockDocumentFragment` implements `appendChild`/`append` (not `insertBefore`); assemble children in
  display order. Keep `tests/helpers/mock_dom.mjs` firing capture listeners before bubble listeners.

## 3. Sandbox, Overlay, Menu, and Visibility Traps
- **`surfaceContext` stripping:** Iframe boundary data is structured-data-only; host strips callbacks
  via `sanitizeExternalSurfaceContext()`.
- **Context menus (`STRAT-PLUGIN-023`):** External `shell.openContextMenu` needs active focus, clamps
  iframe coords to host `iframe.getBoundingClientRect()`, forces `ownerPluginId`, shares a `32`-item /
  depth-`4` submenu budget, and forbids emitting reserved host topics (`shell:context-menu-select`, etc.).
  Fallback submenus (`file_browser_context_menu.js`) use `{ children: [...], label }`; shortcut rows
  split `.sf-context-menu-label` and `.sf-context-menu-shortcut` (assert `.sf-context-menu-label`).
- **Frozen `WindowShellApi`, close-state, visibility, CSS:** `WindowShellApi` is frozen at 19 methods
  (incl. `registerStateProvider`); tile visibility bridges via `window:tile-visibility` ->
  `stratomicon:tile-visibility`; `onCaptureCloseState` caps at `<= 64 KiB`. `visibilitychange`
  thumbnail restore MUST pass `{ requireVisible: true }` so detached/`[hidden]`/`[inert]`/`aria-hidden`
  /`.is-hidden-tile` containers skip reloads. Inherit `.skit-btn-solid` hover (no hardcoded
  `brightness(1.08)`), keep `"This device"` (`data-settings-scope-badge="device"`) on Settings, and
  pair `html[data-motion="reduce"]` with `prefers-reduced-motion: reduce`.

## 4. Per-Slot Entrypoints & Lazy `import()` Symmetry
- Combined fallback `ui/stratomicon-files.js` MUST await `pendingInitialMounts` before `activate()`
  resolves (`sandbox_bootstrap.js` emits `sandbox:mounted` and attaches Settings auto-height on
  resolution) while returning sync cleanups.
- Track cleanups symmetrically across cached/uncached `import()` paths (drop placeholders on abort or
  handoff; short-circuit if disposed/aborted) so `dispose()` never leaks DOM or listeners.
- Lazy `void` UI chunks (`compress`, `batch_rename`, fallback `context_menu`): enforce singleflight
  dedup, `try/catch` `notifyStatus`, upfront in-progress + `overlays.isModalOpen?.()` re-entrancy
  guards (`finally` cleared), and post-`await` modal/popover/visibility checks.

## 5. DOM Reuse, Caching, Event Filtering & Path-Security Traps
- **DOM reuse vs errored-thumbnail retries:** Because non-virtualized panes reuse surviving DOM
  nodes across refreshes (`tryReuseNonVirtualizedView`), `runRefreshPane` MUST call
  `clearErrorCache({ retryMounted: false })` before `fetchNavigationEntries(...)` and invoke
  `retryErroredSlots()` strictly after `commitPaneRender(...)` so navigating away from a folder
  never re-queues RPCs for departed slots while `Ctrl+R` retries surviving errored tiles.
- **Short-TTL adapter cache invalidation:** Call `controller.adapter?.invalidateCache?.()` in
  `file_browser_shell_events.js` before scheduling refreshes on external vault/FS/sibling events so
  updates arriving inside the `35 ms` Vault projection cache window are never served stale.
- **Targeted event filtering completeness:** Broadcast `affectedDirs` (destination + moved source
  parent dirs + renamed/deleted folders) and `affectsPlaces`; match descendant `activeDir` /
  `expandedDirs`, evaluate `mayAffectPlacesForPaths` independently of `relevant`, and fall back to
  a pane refresh when `rawPaths.length > 0` produces `0` mappable paths.
- **POSIX paths, truncated self-copy & `blob:` test mocks:** Gate case-folding on
  `separator === "\\"`; reject `\\` in POSIX vault paths; still probe `existing` on truncated
  directories when `mode === "copy" && isSameRel`; use `blob:null/<id>` (never bare `blob:<id>`) in
  synthetic thumbnail test fixtures (`isSafeThumbnailUrl` validates `blob:` inner origins).
