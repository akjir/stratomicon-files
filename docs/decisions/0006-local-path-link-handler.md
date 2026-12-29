# ADR 0006: Local Path Link Handler Support (`local_path`)

- **Status:** Accepted
- **Date:** 2026-12-29
- **Scope:** `stratomicon-files` (`0.10.0`) registering `STRAT-PLUGIN 0.4.0` `link_handler` for `local_path` links

## Context

`ADR 0004` deferred declaring a `link_handler` block for `local_path` until explicitly requested. Stratomicon now implements authoritative `shell.openExternalLink("local_path", target, options)` routing in `frontend/shell/link_routing.js` and `Settings -> File handling` link-handler selection (`plugin:stratomicon-files`, `external`, or `none`). Opening local filesystem links authored in `.nom` documents (`file:///...`, `/abs/path`, `~/path`, `C:/path`, `C:\path`) directly inside `stratomicon-files` completes the desktop explorer integration while preserving Stratomicon's reveal-only security model.

## Decisions

1. **Declare `link_handler lh-local-path` in `plugin.nom`:**
   - Register `targets local_path`, `window_slot files-browser`, and `priority 100` (default precedence; configurable per device in Stratomicon **Settings -> File handling**).
   - Require zero new manifest permissions (`link_handler` uses existing `file:read` / approved `system_fs:read` paths through `ui/fs_adapter.js`).
2. **Enforce strict defense-in-depth `local_path` and `file:///` normalization:**
   - Add `normalizeFileUriToLocalPath` and `normalizeLocalPathLinkTarget` in `ui/file_browser_path_security.js` (re-exported via `ui/file_browser_paths.js` and `ui/file_browser_model.js`), enforcing `4096`-byte UTF-8 bounds, fatal UTF-8 percent-decoding for lowercase `file:///`, and fail-closed rejection of non-local `file://host/...`, raw spaces, `%00`/NUL, malformed `%XX`, UNC/mixed double separators, `.`/`..` and `%2e%2e` traversal, bare Windows drives, Windows ADS `:`, `~` root/drive resets, lone surrogates, and C0/DEL/C1/BiDi scalars.
   - Resolve normalized candidates per active mode in `ui/file_browser_navigation_helpers.js` (`resolveLocalPathLinkCandidate`), expanding `~` and aligning Windows separators in Desktop System-FS mode and mapping strictly contained non-dotfile paths inside `activeVaultPath` in Vault mode.
3. **Preserve reveal-only semantics and graceful Vault fallback:**
   - Directories navigate directly into the target directory.
   - Files navigate to their parent directory and select, focus, and scroll to the file in the pane (updating the Right Details Inspector) without ever executing or launching the file. Hidden files revealed while `showHidden` is off navigate to the parent directory and display an informational hint without mutating `show_hidden`.
   - In Vault mode (before `system_fs:read` is approved), in-vault absolute paths navigate or reveal inside the vault, while out-of-vault or `~` paths fail closed with a warning pointing to **Settings -> Plugins**.
4. **Coordinate fresh spawns (`launchParams`) and existing windows (`"shell:open-link"`):**
   - Handle `launchParams.kind === "local_path"` during `initializeExplorer` (`ui/file_browser_controller.js` + `ui/file_browser_links.js`) and subscribe per mounted `files-browser` window to host-only `"shell:open-link"` in `ui/file_browser_shell_events.js`.
   - Scope `"shell:open-link"` deliveries to matching `windowId`, deduplicate Stratomicon's immediate post-mount `"shell:open-link"` spawn echo after `launchParams`, coalesce pre-init links (latest wins), and guard async `statPath` completions with monotonic `openLinkEpoch`, `historyEpoch`, and `lifecycleSignal.aborted`.

## Consequences

- Local filesystem links in `.nom` documents open or reveal directly in `stratomicon-files` (spawning a new window or reusing an existing focused Files window), while users retain full control in **Settings -> File handling** to switch back to the OS file manager (`external`) or disable local links (`none`).
- All remaining open design boundaries recorded in `AGENTS.md` and `docs/architecture.md` are now resolved.
