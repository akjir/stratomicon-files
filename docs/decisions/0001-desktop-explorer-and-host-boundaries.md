# ADR 0001: Desktop System File Explorer Architecture and Host Boundaries

- **Status:** Accepted
- **Superseded in part by:** [ADR 0002](0002-adopt-strat-plugin-030-and-system-fs.md), [ADR 0003](0003-host-provided-stratomicon-ui.md), [ADR 0004](0004-adopt-tile-shell-040-and-iframe-sandbox.md), [ADR 0005](0005-multi-window-and-cross-window-transfer.md)
- **Date:** 2026-12-06
- **Scope:** `stratomicon-files` (`0.1.0`)

## Context

`stratomicon-files` started as a provisional `0.1.0` proof of concept validating external `.nomp` packaging, hash-pinned Rust WASM execution, and basic vault browsing. The plugin is now evolving into a full desktop Windows and Linux system file explorer modeled on Folio, Omafile (`omarchy-omafile`), and Norton Commander dual-pane workflows using Stratomicon's vertical viewport split.

Four open design boundaries required explicit user decisions before implementation:
1. Handling missing Windows/Linux system filesystem and shell host APIs in Stratomicon v1.
2. Whether to retain a sandboxed Rust WASM module.
3. Structuring shared UI controllers above `context.shell` for reuse with `app-base`.
4. Placement of the File Details and SVG placeholder preview inspector.

## Decisions

1. **Host-API specification plus immediate Vault v1 fallback adapter:**
   - Specify the required Windows/Linux System-FS (`system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`), App Shell UI extensions (context-menu submenus, shell-tracked dialogs/popovers, expanded icon tokens, optional OS drag-drop bridge), and `stratomicon-library` reuse in [`docs/specs/stratomicon-host-api-extensions.md`](../specs/stratomicon-host-api-extensions.md).
   - Build the full Folio/Omafile/Norton-Commander plugin UI immediately in `stratomicon-files` behind an abstract filesystem adapter (`ui/fs_adapter.js`) that auto-detects `context.systemFs` when Stratomicon implements it and falls back cleanly to Stratomicon's v1 Vault transport (`context.transport` + `context.files`) today.
   - Keep `plugin.nom` version `0.1.0` and request only currently valid `STRAT-PLUGIN 0.2.0` permissions (`config:read`, `config:write`, `file:read`, `file:write`) until Stratomicon lands the new desktop permissions.
2. **Remove Rust WASM for now:**
   - Remove `wasm/`, `stratomicon_files.wasm`, `scripts/build-wasm.sh`, `.cargo/config.toml`, and `clippy.toml`.
   - Under Stratomicon WASM ABI v1 (`wasmi` with zero host imports, 5M fuel, 16 MiB RAM, 8 MiB / 1 MiB JSON caps), WASM cannot perform OS filesystem I/O and adds serialization overhead plus `RiskLevel::High` (`opaque_wasm`) approval friction.
   - Real desktop filesystem operations belong in Stratomicon's native Rust host (reusing `stratomicon-library`). Pure client-side sorting, filtering (`ext:...`), path validation, and UI state remain in zero-dependency vanilla ES modules (`RiskLevel::Medium` `inspectable_script`).
3. **Host primitives in Shell API plus standalone vanilla JS UI kit (`ui/kit/`):**
   - Keep host-coordinated chrome primitives (dialogs/popovers wired to `isModalOpen()`, context-menu submenus, icons) specified as App Shell API extensions.
   - Build reusable, plugin-agnostic UI controllers (`dom_helpers.js`, `split_workspace.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`) inside `ui/kit/` with zero plugin coupling so they can be shared with `app-base` and extracted into a standalone `stratomicon-ui` library.
4. **Dual Inspector surfaces with SVG placeholders:**
   - Render File Details and SVG type placeholders both as the 3rd per-pane view mode (`Columns` / `Details`, matching Folio) and as an optional `right_panel` Inspector view, plus a `Space` Quick Preview overlay.
   - Real file content previews (images, PDF, audio, text diffs) are deferred; crisp safe-DOM SVG placeholders represent every file category until the preview mechanism is chosen.
5. **Platform scope:**
   - Desktop Windows and Linux are primary targets. Mobile support is not targeted for now.

## Consequences

- `stratomicon-files` ships as a smaller, faster, pure vanilla ES-module `.nomp` package (`0.1.0`) with zero Rust/Cargo build steps required in this repository.
- Vertical split (`splittable: true`, `tabs: true`), per-pane breadcrumb/address bars, List/Grid/Columns views, multi-select, marquee selection, cross-pane drag-and-drop, and Norton Commander shortcuts (`Tab`, `F2`, `F5`, `F6`, `F7`, `F8`, `Ctrl+\`) work immediately against Vault v1 and upgrade automatically when Stratomicon adds `context.systemFs` and Shell dialog/submenu APIs.
- All verification gates (`scripts/check-rules.py`, `scripts/pack-plugin.sh`, `node --test`, `tsc --noEmit`) stay fast and zero-dependency.
