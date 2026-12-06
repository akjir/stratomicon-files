# Stratomicon Files

Stratomicon Files (`0.1.0`) is an external (`origin external`) desktop dual-pane file explorer plugin for Stratomicon on Windows and Linux. Inspired by Folio, Omafile (`omarchy-omafile`), and Norton Commander, it integrates with Stratomicon's vertical viewport split and pane-aware tabs using pure vanilla ES modules (`ui/` and reusable `ui/kit/`) with zero build step and zero WASM overhead.

## Features

- **Dual-pane vertical split and tabs:** Uses Stratomicon's native `splittable: true` Viewport and `ShellTabsState` with per-pane path breadcrumb/address bars (`Ctrl+L`), Back/Forward/Up navigation, inline search (`/` with `ext:jpg,png`), and cross-pane tab drag-and-drop.
- **Folio views and SVG placeholders:** Supports List (with inline expandable `>` folder trees), Grid (SVG folder silhouettes and extension-badged file cards), and Columns/Details views plus an optional Right panel Inspector and `Space` Quick Preview modal.
- **Norton Commander workflows and drag-and-drop:** Multi-select (`Shift`/`Ctrl`/marquee rectangle), pointer drag-and-drop across folders, breadcrumbs, sidebar places, Trash, and opposite panes (Move default, `Ctrl`-drag Copy), `F2` rename, `F5`/`F6` cross-pane copy/move, `F7`/`Ctrl+Shift+N` new folder, `F8`/`Delete` Trash, `Shift+Delete` permanent delete, undo/redo, and `?` Keyboard shortcuts modal.
- **Dual-mode filesystem adapter (`STRAT-PLUGIN 0.3.0`):** Activates in Vault mode (`context.transport` + `context.files`) before host permissions are approved and switches live to full Windows/Linux OS browsing (`context.systemFs`, OS Trash, Open With, Open terminal here, directory watches, external OS file drops) once desktop permissions are approved in Stratomicon **Settings -> Plugins**.
- **Standalone vanilla UI kit (`ui/kit/`):** Zero-dependency controllers (`split_workspace`, `selection_engine`, `pointer_drag`, `overlay_service`, `shortcut_manager`, `dom_helpers`) structured for reuse with `app-base` and future plugins.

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

Run fast inner-loop checks:

```bash
./scripts/verify.sh --fast
```

## Install in a Local Stratomicon Vault

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.1.0.nomp "<vault>/.stratomicon/plugins/"
```

Enable **Allow external plugins** under **Settings -> Plugins** in Stratomicon, approve the desktop host permissions (`system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`) for full OS browsing (or leave unapproved for Vault mode), and open **Files** from the Ribbon.

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Codebase Map](docs/codebase-map.md)
- [Plugin Contract Specification](docs/specs/plugin-contract.md)
- [Stratomicon Host API and Shell Extensions Reference](docs/specs/stratomicon-host-api-extensions.md)
- [ADR 0001: Desktop Explorer and Host Boundaries](docs/decisions/0001-desktop-explorer-and-host-boundaries.md)
- [ADR 0002: Adopt STRAT-PLUGIN 0.3.0 and System-FS](docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md)
- [Development and Packaging Guide](docs/guides/development.md)

## License

Licensed under the GNU General Public License v3.0 or later (`GPL-3.0-or-later`). See [`LICENSE`](LICENSE) for details.
