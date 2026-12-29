# Development, Packaging, and Manual Verification Guide

This guide covers testing, `.nomp` packaging, local Stratomicon installation, and manual verification of `stratomicon-files` (`0.18.0`) on Windows and Linux desktop (`STRAT-PLUGIN 0.4.0` Tile App Shell).

## 1. Prerequisites

- Python 3 (for `scripts/check-rules.py` and deterministic `.nomp` packaging).
- Node.js (uses the built-in `node --test` runner; zero npm packages required).
- Sibling checkout of `akjir/stratomicon` at `../stratomicon` (or `STRATOMICON_UI_PATH` pointing to `stratomicon/frontend/stratomicon-ui/index.js`) so Node tests load Stratomicon's real 7-namespace `stratomicon-ui` package (`context.ui`) and run the real `createShellHost` + `IframeSandbox` integration test. Linked worktrees under `../stratomicon-files-wt/<slug>` resolve the primary checkout's sibling `../stratomicon` automatically.
- TypeScript (`tsc`) for static JSDoc checking against `jsconfig.json` and `types/stratomicon-plugin.d.ts` (required by default in `scripts/verify.sh`; pass `--allow-missing-tsc` for non-CI local runs when unavailable).

## 2. Packaging a Deterministic `.nomp` Archive

Build `dist/plugins/stratomicon-files-0.18.0.nomp` (or pass a custom output file path as argument 1):

```bash
./scripts/pack-plugin.sh
./scripts/pack-plugin.sh /tmp/stratomicon-files-0.18.0.nomp
```

The packer includes only canonical runtime files (`plugin.nom`, `rulesets/config.nom`, `ui/` root entry/CSS and domain subdirectories `ui/domain/`, `ui/adapters/`, `ui/ops/`, `ui/views/`, `ui/shell/`, 71 files total), enforces `STRAT-PLUGIN 0.4.0` bounds, excludes development trees (`docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `AGENTS.md`), and prints the canonical `stratomicon-plugin-sha256-v1` digest. Shared `stratomicon-ui` modules and `.skit-*` styles come directly from Stratomicon (`context.ui` and `stratomicon-ui.css`).

## 3. Verification Gates

Run all verification gates (hygiene, version-mirror parity, CSS rules, ES-module DAG, CI/`verify.sh` parity, shell syntax, `.nomp` packaging, Node test suites, sharded Python script tests, and `tsc --noEmit`; quiet failure-only output by default, pass `--verbose` for full passing traces and `--full` for strict CI-pinned `tsc` checks):

```bash
./scripts/verify.sh
./scripts/verify.sh --full
```

Run automated impact-scoped checks (powered by `scripts/impact-scope.py`) or fast inner-loop checks while iterating:

```bash
./scripts/verify.sh --changed
./scripts/verify.sh --changed --mode merge
./scripts/verify.sh --push
./scripts/verify.sh --fast
```

Run rule checks with file-size advisories or the zero-token diff security/performance pre-scanner:

```bash
python3 -B scripts/check-rules.py --show-advisories
python3 -B scripts/check-rules.py --audit-diff HEAD
```

Preview a commit-time minor version bump and mirror sync (`plugin.nom`, docs, and `tests/package_parity.test.mjs`; leaves `rulesets/config.nom` schema version untouched):

```bash
python3 -B scripts/bump-versions.py
```

List active local-only `wt/<slug>` sibling worktrees or install the managed `pre-push` hook (used by `/wt-task` and `/wt-merge`):

```bash
./scripts/wt.sh list
./scripts/wt.sh install-hooks
```

## 4. Local Stratomicon Installation and Manual Walkthrough

1. Copy the packaged archive into your vault's external plugins directory:

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.18.0.nomp "<vault>/.stratomicon/plugins/"
```

2. Launch Stratomicon (`STRAT-PLUGIN 0.4.0` Tile App Shell) on Linux or Windows and open `<vault>`:
   - Open **Settings -> Plugins**, enable **Allow external plugins**, and observe **Stratomicon files** showing `High (Host access)` risk (`host_access`, zero WASM).
   - Before desktop permissions are approved, **Stratomicon files** operates cleanly in Vault mode (double-clicking files opens them inside Stratomicon via `shell.openVaultFile`; right-click exposes `Open externally`).
   - Approve `clipboard:read`, `clipboard:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, and `os:launch` (hash-pinned to `packageSha256`) in **Settings -> Plugins**; Stratomicon live-reloads the plugin into full Desktop System-FS mode with unified clipboard support.
3. Launch **Stratomicon files** from the Top Bar launcher, Command Palette, or **Settings -> Stratomicon files -> Open Stratomicon files**:
   - Verify the multi-instance Tile Window (`files-browser`) opens inside its isolated iframe with a clean single-view path breadcrumb bar (`~` in Desktop System-FS mode or `Vault` before approval, zero internal tabs or split dividers, `Ctrl+L` supports `~` and `~/...` shorthand, `Escape` cancels cleanly).
   - Verify the Left window drawer displays OS `HOME` places (`Home`, `Documents`, `Downloads`, `Music`, `Pictures`, `Videos`, mounts/drives), `PINNED`, `DEVICES`, and `VIEWS` (`Recents`, `Trash`) above its sticky footer (`?` Keyboard shortcuts, View mode toggle `List` <-> `Grid`, and the Sort popover).
4. Verify multi-window exploration, cross-window drag-and-drop, and Desktop System-FS features:
   - Click the toolbar **New window** button (or right-click any folder and select **Open in new window**) to open a second **Stratomicon files** Tile Window tiled side-by-side.
   - Navigate Back/Forward with `Ctrl+[` / `Ctrl+]` (confirming Stratomicon's `Alt+ArrowLeft`/`Alt+ArrowRight` window focus shortcuts remain unobstructed).
   - Select files or folders (`Shift+Click`, `Ctrl+Click`, or marquee drag on empty space) and test both drag-and-drop (onto folders, breadcrumbs, sidebar places, `PINNED`, `Trash`, a second **Files** window, or Stratomicon's Vault Workspace `app-docs`) and unified clipboard (`Ctrl+C`/`Ctrl+X`/`Ctrl+V` across sibling **Files** windows with synchronized cut dimming, between **Files** and `app-docs`, and bidirectionally with the external OS file manager), plus external OS file drops (`windowShell.onExternalFileDrop`).
   - Right-click any file to confirm the in-iframe floating context menu and cascading `Open with >` submenu populate registered OS applications; right-click empty pane space to verify `Open terminal here`.
   - Press `Space` to inspect the SVG placeholder Quick Preview modal and open the Right drawer **Details** view to confirm synchronized selection details, `Symlink target`, and the `Opens with` selector.
   - Open `Trash` from the Left drawer to confirm `Restore` and `Empty Trash` confirmation dialogs.
   - Confirm the bottom `.sf-status-bar` shows item counts, selected file byte totals, transient feedback, and actionable `Undo` buttons, and confirm restarting Stratomicon restores all open **Stratomicon files** windows and their independent directories and view modes via `context.state`.
5. Verify clean teardown:
   - Close the **Stratomicon files** window (or toggle **Stratomicon files** off in **Settings -> Plugins**) and confirm drawers, commands, watchers, overlays, and listeners dispose cleanly without errors.
