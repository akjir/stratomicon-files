# Development, Packaging, and Manual Verification Guide

This guide covers testing, `.nomp` packaging, local Stratomicon installation, and manual verification of `stratomicon-files` (`0.1.0`) on Windows and Linux desktop.

## 1. Prerequisites

- Python 3 (for `scripts/check-rules.py` and deterministic `.nomp` packaging).
- Node.js (uses the built-in `node --test` runner; zero npm packages required).
- Sibling checkout of `akjir/stratomicon` at `../stratomicon` (or `STRATOMICON_UI_PATH` pointing to `stratomicon/frontend/stratomicon-ui/index.js`) so Node tests load Stratomicon's real `stratomicon-ui` package (`context.ui`).
- Optional: TypeScript (`tsc`) for static JSDoc checking against `jsconfig.json` and `types/stratomicon-plugin.d.ts`.

## 2. Packaging a Deterministic `.nomp` Archive

Build `dist/plugins/stratomicon-files-0.1.0.nomp` (or pass a custom output file path as argument 1):

```bash
./scripts/pack-plugin.sh
./scripts/pack-plugin.sh /tmp/stratomicon-files-0.1.0.nomp
```

The packer includes only canonical runtime files (`plugin.nom`, `rulesets/config.nom`, `ui/*`), enforces `STRAT-PLUGIN 0.3.0` bounds, excludes development trees (`docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`), and prints the canonical `stratomicon-plugin-sha256-v1` digest. Shared `stratomicon-ui` modules and `.skit-*` styles come directly from Stratomicon (`context.ui` and `stratomicon-ui.css`).

## 3. Verification Gates

Run all verification gates (hygiene and DAG checks, `.nomp` packaging, Node test suites, and `tsc --noEmit` when available):

```bash
./scripts/verify.sh
```

Run fast inner-loop checks while iterating:

```bash
./scripts/verify.sh --fast
```

Run rule checks with file-size advisories printed:

```bash
python3 scripts/check-rules.py --show-advisories
```

## 4. Local Stratomicon Installation and Manual Walkthrough

1. Copy the packaged archive into your vault's external plugins directory:

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.1.0.nomp "<vault>/.stratomicon/plugins/"
```

2. Launch Stratomicon (`STRAT-PLUGIN 0.3.0`) on Linux or Windows and open `<vault>`:
   - Open **Settings -> Plugins**, enable **Allow external plugins**, and observe **Stratomicon files** showing `High (Host access)` risk (`host_access`, zero WASM).
   - Before desktop permissions are approved, **Stratomicon files** operates cleanly in Vault mode.
   - Approve `system_fs:read`, `system_fs:write`, `system_fs:trash`, and `os:launch` (hash-pinned to `packageSha256`) in **Settings -> Plugins**; Stratomicon live-reloads the plugin into full Desktop System-FS mode.
3. Click the **Files** icon in the Ribbon:
   - Verify the Shell Titlebar displays tabs (`Home` in Desktop System-FS mode or `Vault` before approval, `+` new tab button, `v` tab dropdown) and each Viewport pane displays its path breadcrumb bar (`Ctrl+L` supports `~` and `~/...` shorthand, `Escape` cancels cleanly) directly underneath.
   - Verify the Left panel displays OS `HOME` places (`Home`, `Documents`, `Downloads`, `Music`, `Pictures`, `Videos`, mounts/drives) and `VIEWS` (`Recents`, `Trash`) and its footer renders `?` (Keyboard shortcuts), View mode cycle (`List` -> `Grid` -> `Columns`), and the Sort popover (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`).
4. Verify Desktop System-FS features, vertical dual-pane split, and drag-and-drop:
   - Press `Ctrl+\` (or click the split button) to open the right pane using Stratomicon's vertical split.
   - Drag tabs between panes in the Titlebar and press `Tab` to switch focused panes.
   - Select files (`Shift+Click`, `Ctrl+Click`, or marquee drag on empty space), drag them onto folders/breadcrumbs/opposite pane (`Ctrl`-drag to copy), drag files from an external OS file manager directly into a pane (`onExternalFileDrop`), or press `F5` / `F6` for Norton Commander copy/move.
   - Right-click any file to confirm the `Open with >` submenu populates registered OS applications; right-click empty pane space to verify `Open terminal here`.
   - Press `Space` to inspect the SVG placeholder Quick Preview modal and open the Right panel **Details** view to confirm synchronized selection details, `Symlink target`, and the `Opens with` selector.
   - Open `Trash` from the Left panel to confirm `Restore` and `Empty Trash` confirmation dialogs.
5. Verify clean teardown:
   - Toggle **Stratomicon files** off in **Settings -> Plugins** and confirm all seven Shell surfaces, modals, and stylesheets unmount immediately.
