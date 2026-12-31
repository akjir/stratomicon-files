# Stratomicon Files

Stratomicon Files (`0.22.0`) is an external (`origin external`) desktop multi-window file explorer plugin for
Stratomicon (`STRAT-PLUGIN 0.5.0` Tile App Shell) on Windows and Linux. Modeled on Folio and Omafile, it runs inside
Stratomicon's plugin iframe sandbox (`plugin-bridge/1`) using pure vanilla ES modules (`ui/`), per-slot entrypoints,
host-provided 7-namespace `context.ui`, zero build step, and zero WASM.

## Features

- **Multi-window Tile Shell:** Independent `window_mode multi` Tile Windows (`files-browser`) with zero internal tabs
  or split; spawn siblings via **New window**, **Open in new window**, or Command Palette **New Files window**.
- **Navigation & search:** Breadcrumb/address bar (`Ctrl+L` with `Tab` completion), Back/Forward/Up
  (`Ctrl+[`/`Ctrl+]`/`Backspace`), type-ahead jump, inline search (`/` with `ext:jpg,png`), and per-window session
  restore (`windowShell.registerStateProvider`) plus window Undo.
- **Virtualized views & drawers:** Windowed virtualization (>200 entries) for List (sort headers, inline `>` trees)
  and Grid (`context.thumbnails.createPool` thumbnails, SVG placeholders), Left (`HOME`/`PINNED`/`DEVICES`/`VIEWS`)
  and Right Details Inspector drawers, `Space` Quick Preview, Tier 4 host context menus, and Status bar with Undo.
- **Cross-window DnD & unified clipboard:** Multi-select (`Shift`/`Ctrl`/marquee), `STRAT-PLUGIN-024` drag and drop
  across Files windows and `app-docs`, `STRAT-PLUGIN-025` Shell clipboard (`Ctrl+C`/`X`/`V`, host cut dimming, OS file
  lists), conflict dialogs, Vault index sync, `F2` single/batch rename, compress (`.zip`/`.tar.gz`), and `?` shortcuts.
- **Dual-mode FS & `local_path` links:** Starts in Vault mode (`context.files`, `shell.openVaultFile`) and upgrades
  live to OS browsing (`context.systemFs`, Trash, Open With, terminal, watches, external drops) upon permission
  approval in **Settings -> Plugins**. Handles `local_path` links from `.nom` documents.

## Supported Platforms

| Platform | Status | Notes |
| :--- | :--- | :--- |
| Linux | Supported | Primary desktop target (POSIX `+x`, OS Trash, Open With via `systemFs`). |
| Windows | Supported | Primary desktop target (drive paths, Recycle Bin, Open With via `systemFs`). |
| macOS / Mobile | Out of scope | Not targeted for now. |

## Verify and Package

Prerequisites: Python 3 and Node.js (zero npm packages required).

```bash
./scripts/verify.sh --changed
./scripts/verify.sh --fast
./scripts/pack-plugin.sh
./scripts/verify.sh
```

## Install in a Local Stratomicon Vault

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.22.0.nomp "<vault>/.stratomicon/plugins/"
```

Enable **Allow external plugins** in **Settings -> Plugins**, approve clipboard and desktop host permissions
(`clipboard:*`, `system_fs:*`, `os:launch`) for full OS browsing, and launch **Files** from the Top Bar or Settings.

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Codebase Map](docs/codebase-map.md)
- [Plugin Contract Specification](docs/specs/plugin-contract.md)
- [Stratomicon Host API and Shell Extensions](docs/specs/stratomicon-host-api-extensions.md)
- [Development and Packaging Guide](docs/guides/development.md)
- Decisions: [ADR 0001](docs/decisions/0001-desktop-explorer-and-host-boundaries.md),
  [0002](docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md),
  [0003](docs/decisions/0003-host-provided-stratomicon-ui.md),
  [0004](docs/decisions/0004-adopt-tile-shell-040-and-iframe-sandbox.md),
  [0005](docs/decisions/0005-multi-window-and-cross-window-transfer.md),
  [0006](docs/decisions/0006-local-path-link-handler.md),
  [0007](docs/decisions/0007-adopt-strat-plugin-050-and-dev-sdk.md)

## License

GNU General Public License v3.0 or later (`GPL-3.0-or-later`). See [`LICENSE`](LICENSE).
