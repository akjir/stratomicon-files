# Stratomicon Files

Stratomicon Files (`0.21.0`) is an external (`origin external`) desktop multi-window file explorer plugin for Stratomicon (`STRAT-PLUGIN 0.5.0` Tile App Shell) on Windows and Linux. Modeled on Folio and Omafile (`omarchy-omafile`), it runs inside Stratomicon's isolated external plugin iframe sandbox (`plugin-bridge/1`) using pure vanilla ES modules (`ui/`), per-slot entrypoints (`ui/entries/`), Stratomicon's host-provided 7-namespace `context.ui` (`stratomicon-ui`, see [ADR 0003](docs/decisions/0003-host-provided-stratomicon-ui.md) through [ADR 0007](docs/decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md)), and zero build step or WASM overhead.

## Features

- **Multi-window Tile Shell exploration and session restore:** Runs as independent `window_mode multi` Tile Windows (`files-browser`) with zero internal tabs or internal split. Spawn additional windows side-by-side via toolbar **New window**, folder context-menu **Open in new window**, or Command Palette **New Files window**, with per-window breadcrumb/address bars (`Ctrl+L` with `Tab`/`Shift+Tab` directory completion), Back/Forward/Up navigation (`Ctrl+[` / `Ctrl+]` / `Backspace`), type-ahead filename jump, inline search (`/` with `ext:jpg,png`, relative subpaths, and `<mark>` highlights), and per-window `windowShell.registerStateProvider` plus window Undo (`onCaptureCloseState`/`restoredState`) persistence.
- **Virtualized views, natural sorting, and Tile Window drawers:** Supports windowed virtualization (>200 entries) across List (clickable `Name`/`Size`/`Modified` column headers, natural directional sorting, inline `>` folder trees) and Grid (central thumbnails via `context.thumbnails.createPool`, SVG folder silhouettes, and extension-badged file cards) views (independent view mode per window), a Left drawer (`HOME`, `PINNED` with drag-to-pin and drag-reorder, `DEVICES`, `VIEWS`, plus sticky `?` / view-toggle / Sort footer), a Right Details Inspector drawer, `Space` Quick Preview, Tier 4 host-brokered context menus (`Open with >`, Kando-style radial pie menu, and `Shift+Right-Click` classic fallback), and an in-window Status bar with selected file byte totals and Undo actions.
- **Cross-window drag-and-drop, unified clipboard, and Vault Workspace interop:** Multi-select (`Shift`/`Ctrl`/marquee rectangle), host-brokered `STRAT-PLUGIN-024` cross-window drag-and-drop across Files windows, folders, breadcrumbs, sidebar places, `PINNED` zone, Trash, and Stratomicon's Vault Workspace (`app-docs`), unified `STRAT-PLUGIN-025` Shell clipboard (`Ctrl+C`/`Ctrl+X`/`Ctrl+V` across sibling Files windows with host-tracked cut dimming, `app-docs`, and bidirectional OS file-manager file lists) with Move default, `Ctrl`-drag Copy, Replace/Skip/Keep both conflict resolution, and Vault index synchronization, plus `F2` rename, `F7`/`Ctrl+Shift+N` new folder, `Ctrl+Alt+N` new file, `F8`/`Delete` Trash, `Shift+Delete` permanent delete, undo/redo, host-routed Command Palette commands, and `?` Keyboard shortcuts modal.
- **Dual-mode filesystem adapter and `local_path` link handling (`STRAT-PLUGIN 0.5.0`):** Activates in Vault mode (`context.transport`, `context.files`, and `shell.openVaultFile` with Vault `Open externally`) before host permissions are approved and switches live to full Windows/Linux OS browsing (`context.systemFs`, OS Trash, Open With, Open terminal here, directory watches, external OS file drops) once desktop permissions are approved in Stratomicon **Settings -> Plugins**. Registers a `local_path` `link_handler` so local filesystem links from `.nom` documents open folders or reveal files directly in Files (configurable in **Settings -> File handling**).
- **Host-provided UI kit (`context.ui` / `stratomicon-ui`):** Consumes Stratomicon's frozen 7-namespace `context.ui` (`components`, `dom`, `theme`, `selection`, `pointerDrag`, `overlays`, `shortcuts`) and `stratomicon-ui.css` with zero bundled UI kit copies.

## Supported Platforms

| Platform | Status | Notes |
| :--- | :--- | :--- |
| Linux | Supported | Primary desktop target (Folio/Omafile workflow, POSIX executable bit when `systemFs` is active). |
| Windows | Supported | Primary desktop target (drive paths and Recycle Bin when `systemFs` is active). |
| Mobile (Android / iOS) | Out of scope | Not targeted for now. |
| macOS | Out of scope | Not targeted. |

## Package and Verify

Prerequisites: Python 3 and Node.js (zero npm packages required).

```bash
./scripts/pack-plugin.sh
./scripts/verify.sh
```

Run impact-scoped or fast inner-loop checks:

```bash
./scripts/verify.sh --changed
./scripts/verify.sh --fast
```

## Install in a Local Stratomicon Vault

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.21.0.nomp "<vault>/.stratomicon/plugins/"
```

Enable **Allow external plugins** under **Settings -> Plugins** in Stratomicon, approve the clipboard and desktop host permissions (`clipboard:read`, `clipboard:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`) for full OS browsing and unified clipboard (or leave unapproved for Vault mode), and launch **Files** from the Top Bar launcher, Command Palette, or Settings.

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Codebase Map](docs/codebase-map.md)
- [Plugin Contract Specification](docs/specs/plugin-contract.md)
- [Stratomicon Host API and Shell Extensions Reference](docs/specs/stratomicon-host-api-extensions.md)
- [ADR 0001: Desktop Explorer and Host Boundaries](docs/decisions/0001-desktop-explorer-and-host-boundaries.md)
- [ADR 0002: Adopt STRAT-PLUGIN 0.3.0 and System-FS](docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md)
- [ADR 0003: Host-Provided Stratomicon UI](docs/decisions/0003-host-provided-stratomicon-ui.md)
- [ADR 0004: Adopt Tile App Shell 0.4.0 and Iframe Sandbox](docs/decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md)
- [ADR 0005: Multi-Window Explorer and Cross-Window Drag and Drop](docs/decisions/0005-multi-window-and-cross-window-transfer.md)
- [ADR 0006: Local Path Link Handler Support](docs/decisions/0006-local-path-link-handler.md)
- [ADR 0007: Adopt STRAT-PLUGIN 0.5.0 and Dev SDK](docs/decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md)
- [Development and Packaging Guide](docs/guides/development.md)

## License

Licensed under the GNU General Public License v3.0 or later (`GPL-3.0-or-later`). See [`LICENSE`](LICENSE) for details.
