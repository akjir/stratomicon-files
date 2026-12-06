# Development, Packaging, and Manual Verification Guide

This guide covers testing, `.nomp` packaging, local Stratomicon installation, and manual verification of `stratomicon-files` (`0.1.0`) on Windows and Linux desktop.

## 1. Prerequisites

- Python 3 (for `scripts/check-rules.py` and deterministic `.nomp` packaging).
- Node.js (uses the built-in `node --test` runner; zero npm packages required).
- Optional: TypeScript (`tsc`) for static JSDoc checking against `jsconfig.json` and `types/stratomicon-plugin.d.ts`.

## 2. Packaging a Deterministic `.nomp` Archive

Build `dist/plugins/stratomicon-files-0.1.0.nomp` (or pass a custom output file path as argument 1):

```bash
./scripts/pack-plugin.sh
./scripts/pack-plugin.sh /tmp/stratomicon-files-0.1.0.nomp
```

The packer includes only canonical runtime files (`plugin.nom`, `rulesets/config.nom`, `ui/*`, `ui/kit/*`), enforces `STRAT-PLUGIN 0.2.0` bounds, excludes development trees (`docs/`, `images/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`), and prints the canonical `stratomicon-plugin-sha256-v1` digest.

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

2. Launch Stratomicon on Linux or Windows and open `<vault>`:
   - Open **Settings -> Plugins**, enable **Allow external plugins**, and verify **Stratomicon files** activates immediately as `Medium` risk (`inspectable_script`, zero WASM approval needed).
3. Click the **Files** icon in the Ribbon:
   - Verify the Shell Titlebar displays tabs (`Vault`, `+` new tab button, `v` tab dropdown) and each Viewport pane displays its path breadcrumb bar directly underneath.
   - Verify the Left panel displays `HOME` places and `VIEWS` (`Recents`, `Trash`) and its footer renders `?` (Keyboard shortcuts), View mode cycle (`List` -> `Grid` -> `Columns`), and the Sort popover (`Name`, `Kind`, `Newest`, `Oldest`, `Size`, `Folders first`).
4. Verify vertical dual-pane split and drag-and-drop:
   - Press `Ctrl+\` (or click the split button) to open the right pane using Stratomicon's vertical split.
   - Drag tabs between panes in the Titlebar and press `Tab` to switch focused panes.
   - Select files (`Shift+Click`, `Ctrl+Click`, or marquee drag on empty space), drag them onto folders/breadcrumbs/opposite pane (`Ctrl`-drag to copy), or press `F5` / `F6` for Norton Commander copy/move.
   - Press `Space` to inspect the SVG placeholder Quick Preview modal and open the Right panel **Details** view to confirm synchronized selection details.
5. Verify clean teardown:
   - Toggle **Stratomicon files** off in **Settings -> Plugins** and confirm all seven Shell surfaces, modals, and stylesheets unmount immediately.
