# Development, Packaging, and Manual Verification Guide

Testing, deterministic `.nomp` packaging, dev-mode loading, local install, and manual QA for `stratomicon-files`
(`0.22.0`) on Windows and Linux desktop (`STRAT-PLUGIN 0.5.0` Tile App Shell).

## 1. Prerequisites

- **Python 3:** Runs `scripts/check-rules.py`, tooling scripts, and the portable `.nomp` fallback packager.
- **Node.js:** Built-in `node --test` runner; zero runtime or dev npm packages required.
- **Sibling `akjir/stratomicon` checkout:** At `../stratomicon` (or `STRATOMICON_SDK_DIR` / `STRATOMICON_UI_PATH`) for
  real 7-namespace `stratomicon-ui` and Dev SDK `createPluginTestHost` / `loadPluginDescriptorFromDir`. Linked
  worktrees under `../stratomicon-files-wt/<slug>` resolve the primary sibling automatically.
- **Optional `strat-plugin` CLI:** Discovered via `STRAT_PLUGIN_BIN`, `PATH`, or `../stratomicon/build/cargo/` for
  `strat-plugin check .`, `pack`, and `dev`.
- **TypeScript (`tsc`):** JSDoc type checking against `jsconfig.json` and `types/*.d.ts` (required by default in
  `verify.sh`; pass `--allow-missing-tsc` only for non-CI local runs).

## 2. Verification & Agent-DX CLI Reference

`scripts/verify.sh` uses `scripts/impact-scope.py` for automated scoping with quiet failure-only output by default
(add `--verbose` for passing traces).

| Command | Purpose |
| :--- | :--- |
| `./scripts/verify.sh --fast` | Fast inner-loop rules + scoped unit tests. |
| `./scripts/verify.sh --changed` | Impact-scoped rules, `strat-plugin check`, tests, and `tsc` for dirty tree. |
| `./scripts/verify.sh --changed --mode merge` | Merge-mode scoped gate used by `/commit` and `/wt-merge`. |
| `./scripts/verify.sh --paths <file...>` | Impact-scoped verification for an explicit list of repo-relative paths. |
| `./scripts/verify.sh --push` | Full pre-push gate with `build/.verify-stamp` cross-commit reuse. |
| `./scripts/verify.sh --full --timing` | Full CI/release gate (strict pinned `tsc`) with per-track timings. |
| `strat-plugin check .` | Unified Stratomicon manifest, CSS/JS lint, and test DOM-assertion check. |
| `python3 -B ../stratomicon/sdk/tools/check-plugin-hygiene.py .` | Upstream SDK hygiene checker directly. |
| `python3 -B scripts/check-rules.py --json` | Machine-readable rules, DAG, `ui/domain/` purity, Settings isolation, mirrors. |
| `python3 -B scripts/check-rules.py --show-advisories` | Include file-size advisories (`>800`L) in rule output. |
| `python3 -B scripts/check-rules.py --audit-diff HEAD --json` | Zero-token diff security/performance pre-scanner. |
| `python3 -B scripts/impact-scope.py --reverse-deps <path> --json` | List all JS modules and tests transitively depending on `<path>`. |
| `python3 -B scripts/bump-versions.py --check --json` | Verify version mirrors match `plugin.nom` (exit `1` on drift; omit to preview). |
| `./scripts/wt.sh list --json` / `ready-list --json` / `status <slug> --json` | Inspect active `wt/<slug>` worktrees (`install-hooks` adds `pre-push`). |
| `python3 -B scripts/wt-title.py ready-queue --json` | Machine-readable merge queue classification for worktree conversations. |

> [!NOTE]
> `.github/workflows/ci.yml` keeps Linux + Windows CI verification with `STRATOMICON_SDK_DIR`. Once Stratomicon tags
> a release shipping `.github/workflows/plugin-verify.yml@<X.Y.Z>`, CI can optionally adopt it alongside Windows parity.

## 3. Packaging a Deterministic `.nomp` Archive

```bash
./scripts/pack-plugin.sh
./scripts/pack-plugin.sh /tmp/stratomicon-files-0.22.0.nomp
```

- Builds `dist/plugins/stratomicon-files-0.22.0.nomp`, enforces zero-WASM, and prints `stratomicon-plugin-sha256-v1`.
- Delegates to `strat-plugin pack` when present (or Python fallback when absent / `STRAT_PLUGIN_BIN=none`).
- Packages only canonical runtime files (SSOT: `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs`), enforces
  `STRAT-PLUGIN 0.5.0` size bounds (`<= 4 MiB` asset, `<= 32 MiB` archive, `<= 64 MiB` uncompressed), omits dev trees.

## 4. Dev-Mode Loading and Local Installation

### Fast Dev-Mode Iteration (`STRAT-PLUGIN 0.5.0`)

```bash
strat-plugin dev . --trust-host-permissions
# Or directly via Stratomicon desktop binary:
stratomicon --dev-plugin "$PWD" --dev-trust-host-permissions
```

After editing JS or CSS, run **Reload plugins** (`shell:reload-plugins`) in Command Palette and inspect live
`plugin-bridge/1` traffic in **Log -> Bridge Inspector** (`app-log`).

### Packaged `.nomp` Installation

```bash
mkdir -p "<vault>/.stratomicon/plugins"
cp dist/plugins/stratomicon-files-0.22.0.nomp "<vault>/.stratomicon/plugins/"
```

## 5. Manual QA Checklist

1. **Permissions & live upgrade:** Enable **Allow external plugins** in **Settings -> Plugins**; verify **Files**
   shows `High (Host access)` (zero WASM), works in Vault mode before approval, and live-reloads into System-FS mode
   after approving `clipboard:*`, `system_fs:*`, and `os:launch`.
2. **Launch & drawers:** Open **Files** from Top Bar, Command Palette, or **Settings -> Files -> Open Files**; verify
   breadcrumb/address bar (`Ctrl+L`, `~`, `Tab`, `Escape`), Left drawer (`HOME`, `PINNED`, `DEVICES`, `VIEWS`, footer),
   and Right Details Inspector.
3. **Multi-window & shortcuts:** Spawn a sibling window via **New window** or **Open in new window**; verify
   `Ctrl+[` / `Ctrl+]` Back/Forward without blocking Stratomicon's `Alt+ArrowLeft` / `Alt+ArrowRight`.
4. **Transfers & clipboard:** Test multi-select (`Shift`/`Ctrl`/marquee), cross-window DnD (Files <-> Files,
   Files <-> `app-docs`, `PINNED`, `Trash`), unified `Ctrl+C`/`X`/`V` with cut dimming and OS paste, conflicts, and
   external OS file drops.
5. **Menus, previews, Trash & state:** Verify Tier 4 context menu (`Open with >`, `Open terminal here`,
   `Shift+Right-Click`), `Space` Quick Preview, Trash `Restore`/`Empty Trash`, `.sf-status-bar` totals + `Undo`,
   restart state restore (`windowShell.registerStateProvider`), and clean teardown on close/disable.
