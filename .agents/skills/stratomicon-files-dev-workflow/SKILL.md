---
name: stratomicon-files-dev-workflow
description: Develops, builds, packages, deploys, and tests the external Stratomicon Files plugin (zero-WASM STRAT-PLUGIN 0.4.0 vanilla ES-module Tile App Shell UI) using Red-Green-Refactor TDD, sibling host contract checks, and AGENTS.md invariants.
---

# Stratomicon Files Development Workflow

Enforce `AGENTS.md` and **`javascript-standards`** (`.agents/skills/javascript-standards/SKILL.md`) for all `.js`/`.mjs` work.

## 1. Orientation & Host Boundary Checks
- Check `docs/codebase-map.md`, `docs/architecture.md`, and `docs/specs/stratomicon-host-api-extensions.md` first for module boundaries; range-read large files (`P-FILE-SIZE`).
- When debugging iframe layout, Settings surfaces, `plugin-bridge/1` RPCs, `STRAT-PLUGIN-024` cross-window transfer, or `Settings -> File handling` routing, inspect the sibling `../stratomicon` repository read-only (`frontend/plugin-host/`, `frontend/shell/`, `plugins/core/app-docs/ui/`, `frontend/styles/`, `crates/`) to separate plugin bugs from host gaps. Never modify `../stratomicon` from this repo; exhaust plugin-side fixes first and provide a minimal Stratomicon Core prompt with verified file/line evidence only when host changes are strictly necessary.
- **Post-Host-Change Contract Audit:** Whenever Stratomicon Core lands host changes, inspect `git -C ../stratomicon show <commit>` read-only and verify:
  1. RPC ordering against `isAuthorizedInteractive()` and `navigator.userActivation.isActive` (call `shell.spawnWindow` before `shell.closeSettings`; avoid extra pre-launch `await` RPCs before `shell.openSystemFile`).
  2. External `plugin-bridge/1` async safety: skip sibling `shell.emit(...)` when `parentSignal.aborted` during teardown, wrap every `shell.emit(...)` in `Promise.resolve(...).catch(() => {})`, and keep per-window overrides (`viewMode`) local to window state rather than broadcasting global `config.nom` mutations to sibling windows.
  3. Host error-toast side effects on rejected paths (skip File handling for symlinks and dot-prefixed vault segments so Stratomicon does not emit `SystemFsInvalidPath` or `PathExcluded` toasts).
  4. TypeScript parity between `../stratomicon/frontend/types/*.d.ts` and `types/stratomicon-plugin.d.ts`, plus `context.files` method signatures (`moveFolder(oldRelativePath, newRelativePath)`).
  5. End-to-end `createShellHost` + `IframeSandbox` (`plugin-bridge/1`) coverage in `tests/file_browser_workspace_state.test.mjs`:
     - `importPluginModule` receives the entry URL string, Core window IDs use `<pluginId>:<slotId>`, and mounted frame surfaces live on `sandbox.frames.at(-1).surface`.
     - Set explicit `clientWidth`/`clientHeight` and `getBoundingClientRect` on `#tile-stage` before spawning tiled windows or running `STRAT-PLUGIN-024` drop hit-tests; external window iframes mount Left/Right drawers in the same `localX`/`localY` CSS viewport coordinate space as the pane.
     - Mock `baseTransport.pluginMoveVaultFile(pluginId, oldPath, newPath)` for Vault moves, and `await settleSandboxMessages(...)` between `shell.dispose()` and `sandbox.dispose()` so iframe cleanup clears timers cleanly.
- Preserve the unidirectional ES-module DAG (`0` circular SCCs across `ui/`), zero WASM, zero runtime npm dependencies, and zero frontend build step (`P-MINIMAL-DEPS`).
- Scripts: `./scripts/verify.sh --fast` (inner TDD loop), `./scripts/verify.sh` (full rules, `.nomp` pack, Node tests, Python script tests, and direct `tsc --noEmit -p jsconfig.json`; never `npx tsc`), `./scripts/pack-plugin.sh` (deterministic `.nomp` archive), `./scripts/wt.sh` (isolated `wt/<slug>` worktrees).
- Cross-OS script & workspace hygiene:
  - In `scripts/*.py` and `tests/scripts/*.py`, always pass `encoding="utf-8"` to `Path.read_text()`/`write_text()` and `newline="\n"` to `write_text()`, set `sys.dont_write_bytecode = True`, invoke Python with `-B` in shell scripts and workspace tasks (`unittest discover` writes `__pycache__/*.pyc` on import before module-level code runs), never call bare `"bash"` or `"sh"` in subprocesses (use `resolve_bash_executable()` and `run_cmd()` from `tests/scripts/shell_helpers.py`), and clear `ANTIGRAVITY_LS_ADDRESS`/`ANTIGRAVITY_CSRF_TOKEN`/`ANTIGRAVITY_CONVERSATION_ID` in subprocess test harnesses so tests never mutate live Antigravity conversation titles. In `tests/*.mjs`, use `fileURLToPath(new URL(..., import.meta.url))` instead of `.pathname`.
  - `scripts/check-rules.py` requires every executable (`+x`) top-level `scripts/*.{sh,py}` file to be referenced by a task in `stratomicon-files.code-workspace` (keep internal helpers invoked only by another script, such as `scripts/wt-title.py`, non-executable `0644`), and validates any workspace task `args` token ending in `.py`/`.sh`/`.js`/`.mjs`/`.json`/`.nom` as a literal repository file path (avoid glob tokens like `-p test_*.py`; use `-m unittest discover -s tests/scripts`).
- **Syncing Skills & Tooling from `../stratomicon`:** Inspect both `git -C ../stratomicon log` and uncommitted `git -C ../stratomicon status --short` / `diff` read-only. Sync project-independent standards (`javascript-standards`, `rust-standards`) verbatim, and adapt workflow skills (`wt-task`, `wt-merge`, `commit`, `red-team-audit`, `release`) to `stratomicon-files` boundaries: zero Rust/Cargo/WASM, pinned `0.1.0` version (`plugin.nom`, `rulesets/config.nom`), single `jsconfig.json`, `../stratomicon-files-wt/<slug>` worktree root, and secret staging guards exempting tracked `rulesets/config.nom`.

## 2. TDD Cycle (`P-TDD-FIRST`)
1. **Baseline:** Verify the targeted suite (`node --test tests/<suite>.test.mjs` or `./scripts/verify.sh --fast`).
2. **Red (`P-TEST-MIRROR`):** Add or update mirrored tests per `javascript-standards` Sec 5 and `AGENTS.md` Sec 4 (`M-HOST-UI-RESOLUTION`, `M-PATH-EDGE-TESTS`, `M-DELIM-INJECT-TESTS`, `M-ADAPTER-TESTS`, `M-SHELL-LIFECYCLE-TESTS`, `M-PACKAGE-PARITY-TESTS`); confirm failure. In `tests/helpers/mock_dom.mjs`, destructure `const { windowId } = harness.mountWindow()` when passing window IDs to `dropTransfer`/`unmountWindow`.
3. **Green:** Implement minimal vanilla ES-module code enforcing `context.ui` safe-DOM builders, `ui/fs_adapter.js` host mediation (`Settings -> File handling` on non-symlink desktop files via `shell.openSystemFile` first when available, legacy `shell.openVaultFile` fallback on older hosts excluding dot-prefixed segments, before `systemFs.openWithApp`; Vault index sync via `ui/fs_adapter_vault_bridge.js`), Sentence case UI, reactive `core:*` and sibling-window updates, `dispose()`/`AbortController` guards, and `context.log` diagnostics.
4. **Refactor:** Audit against `javascript-standards` (load `references/` for DOM/security/async). Review domain/UI splits only if a prod file >~800L or JS closure >~300L.
5. **Parallel Waves (`P-SUBAGENT-ISOLATION`):** Disjoint `Write Set`s per write subagent; verify assigned targets per subagent, then run full gates once at the wave barrier.
6. **Sync & Verify:** Apply `update-documentation` (and `changelog-updater` only when `CHANGELOG.md` applies), then run `./scripts/verify.sh`.

## 3. Deploying `.nomp` to the Active Local Stratomicon Vault
When the user asks to copy or install the packaged `.nomp` into their active/start vault:
1. Resolve the active vault path from `~/.local/share/stratomicon/config.nom` (`vaults.active_id` -> matching `vault <id> { path "..." }`).
2. Ensure `dist/plugins/stratomicon-files-<version>.nomp` is fresh (`./scripts/pack-plugin.sh` if source files changed).
3. Copy the archive into `<vault>/.stratomicon/plugins/` and confirm parity with `sha256sum`.
4. Note in the reply that if the package SHA-256 changed, desktop host permissions (`system_fs:*`, `os:launch`) must be re-approved under **Settings -> Plugins** in Stratomicon.
