# Stratomicon Files AI Agent Rules

> [!IMPORTANT]
> Put descriptive docs under `docs/` (`architecture.md`, `codebase-map.md`, `specs/`, `guides/`, `decisions/`).
> Keep only `AGENTS.md`, `.agents/skills/`, `README.md`/`CHANGELOG.md`, `jsconfig.json`,
> `stratomicon-files.code-workspace`, and runtime/build roots at repo root. Keep this file well below `24,000` bytes.

## 1. Project Identity & Hard Invariants

External (`origin external`) desktop multi-window file explorer for Stratomicon (`Windows` and `Linux`;
`STRAT-PLUGIN 0.5.0` Tile App Shell, `window_mode multi`, zero tabs/split, `<iframe sandbox="allow-scripts">`).

| Invariant | Rule | Enforced By |
| :--- | :--- | :--- |
| External origin | `origin "external"`; forbid `required true`, `ribbon_bottom`, `log:read`, `log:manage`. | `check-rules.py` |
| Zero WASM / npm | `P-MINIMAL-DEPS`: pure vanilla ES modules (`ui/`) + `context.ui`; no deps without approval. | `check-rules.py`, `pack-plugin.sh` |
| `ui/` DAG & purity | `P-ACYCLIC-DAG`: `0` cycles; `ui/domain/` DOM-free; `files_settings_entry.js` isolated. | `check-rules.py` |
| Sibling host repo | Inspect `../stratomicon` read-only for host contracts; NEVER edit `../stratomicon`. | Policy |
| Host-mediated I/O | `P-IO-ISOLATION`: FS via `ui/adapters/fs_adapter.js`; forbid `fetch`, `EventSource`, `__TAURI__`. | `check-rules.py` |
| Safe DOM & CSS | `P-NO-INNER-HTML`, no `eval`/`Function`; Tier 2 tokens, `.sf-*`, `z-index <= 1200`, reduced motion. | `check-rules.py` |
| Commits & bumps | Never commit unprompted; bump `0.X.0 -> 0.(X+1).0` on prod edits only (`/commit`, `/wt-merge`). | `bump-versions.py` |
| SPDX & modularity | `P-LICENSE-HEADER` (2-line GPL-3.0+); no `export *`, dead code, or `@ts-ignore`; cue `>800`L. | `check-rules.py` |
| Language & hygiene | `P-LANG-RULES`: factual English, Sentence case UI, no emojis/`---`/em dashes, LF, 1 EOF newline. | `check-rules.py` |
| Logging & secrets | `context.log` only; gate verbose `debug`; forbid `console.log`/`info`; never log private content. | `check-rules.py` |

## 2. Quick Command Cheat Sheet

| Task | Command |
| :--- | :--- |
| Fast inner-loop verify | `./scripts/verify.sh --fast` |
| Scoped verify (working tree) | `./scripts/verify.sh --changed` |
| Merge-mode scoped verify | `./scripts/verify.sh --changed --mode merge` |
| Explicit path-scoped verify | `./scripts/verify.sh --paths <file...>` |
| Pre-push / full CI + timing | `./scripts/verify.sh --push` / `./scripts/verify.sh --full --timing` |
| JSDoc type check (never `npx tsc`) | `tsc --noEmit -p jsconfig.json` |
| Single Node test (OOM-capped) | `systemd-run --user --scope -p MemoryMax=4G -- timeout 60 node --test --test-force-exit --test-timeout=30000 tests/<file>.test.mjs` |
| Diff audit & JSON rules | `python3 -B scripts/check-rules.py --audit-diff HEAD --json` |
| Reverse JS dependency lookup | `python3 -B scripts/impact-scope.py --reverse-deps <file> --json` |
| Pack `.nomp` & mirror check | `./scripts/pack-plugin.sh` / `python3 -B scripts/bump-versions.py --check --json` |
| Worktrees & ready queue | `./scripts/wt.sh list --json` / `./scripts/wt.sh ready-list --json` |

## 3. Task-to-File Routing

| Concern | Primary Files | Primary Test |
| :--- | :--- | :--- |
| Manifest & config | `plugin.nom`, `rulesets/config.nom`, `ui/domain/file_browser_config.js` | `package_parity.test.mjs` |
| Paths & local links | `ui/domain/file_browser_path_security.js`, `file_browser_paths.js`, `ui/ops/file_browser_links.js` | `file_browser_model.test.mjs` |
| FS adapters & bridge | `ui/adapters/fs_adapter.js`, `fs_adapter_vault.js`, `fs_adapter_vault_bridge.js`, `fs_adapter_capabilities.js` | `fs_adapter.test.mjs` |
| Clipboard (`025`) | `ui/ops/file_browser_clipboard.js`, `ui/domain/file_browser_transfer_codec.js` | `file_browser_clipboard.test.mjs` |
| Cross-window DnD (`024`) | `ui/shell/file_browser_transfer_drag.js`, `file_browser_transfer_hit_test.js`, `ui/ops/file_browser_transfer.js` | `file_browser_transfer_drag.test.mjs` |
| Context menus (`023`) | `ui/shell/file_browser_menu_dispatch.js`, `file_browser_menu_actions.js`, `ui/views/file_browser_menus.js` | `file_browser_menus.test.mjs` |
| Thumbnails & previews | `ui/ops/file_browser_thumbnails.js`, `file_browser_preview_cache.js`, `ui/views/file_browser_preview_modal.js` | `file_browser_thumbnails.test.mjs` |
| Virtualized views & CSS | `ui/views/file_browser_pane_content.js`, `file_browser_pane_virtual_slice.js`, `ui/stratomicon-files.css` | `file_browser_virtualizer.test.mjs` |
| Window runtime & state | `ui/entries/files_window_entry.js`, `ui/shell/file_browser_window_runtime.js`, `file_browser_workspace_state.js` | `shell_iframe_sandbox.test.mjs` |
| Settings surface | `ui/entries/files_settings_entry.js`, `ui/shell/file_browser_settings_surface.js`, `ui/views/file_browser_settings_view.js` | `architecture_optimization.test.mjs` |
| Scripts & packaging | `scripts/verify.sh`, `check-rules.py`, `impact-scope.py`, `bump-versions.py`, `pack-plugin.sh`, `wt.sh` | `tests/scripts/test_*.py` |

## 4. High-Impact Gotchas

1. `strictNullChecks: false` in `jsconfig.json`: write explicit nullable/union JSDoc types so `tsc` catches drift.
2. Adding, moving, or deleting `ui/` files requires updating `EXPECTED_RUNTIME_FILES` in `package_parity.test.mjs`.
3. Never pass DOM/mock nodes or cyclic graphs to `node:assert/strict`: project to primitives first (Node v26 OOM diff).
4. Append `.catch(() => {})` to every `shell.emit(...)` because `plugin-bridge/1` `emit` returns a Promise.
5. In Settings buttons, call `shell.spawnWindow` before `shell.closeSettings()` to keep `isAuthorizedInteractive()`.
6. Skip `Settings -> File handling` for symlinks and dot-segments; launch symlinks directly via `systemFs.openWithApp`.
7. Use `context.settings` (`settings.watch`); retired `context.config`, `data-density`, and `--surface-2` fail rules.
8. Leave host keys unbound (`Alt+ArrowLeft/Right`, `Alt+D`, `Ctrl+T/W/Tab/\`, `Ctrl+Shift+D`, `F5/F6`); use `Ctrl+[/]`.
9. Use `fileURLToPath(new URL(..., import.meta.url))` (not `.pathname`) and pass `{ windowId }` with `mock_dom.mjs`.
10. Scripts: run `python3 -B`, pass `encoding="utf-8"`, never `.lstrip("./")` (corrupts dotfiles), avoid bare `bash`.
11. Never batch file edits and test/verify runs in one parallel tool turn; apply edits first, then verify.
12. Preserve exact version-mirror patterns in `README.md` and `docs/`; check with `scripts/bump-versions.py --check`.

## 5. Workflow, SSOT & Open Boundaries

- **TDD (`P-TDD-FIRST`):** Red-Green-Refactor (failing test -> minimal code -> refactor -> green gates).
- **Subagent isolation (`P-SUBAGENT-ISOLATION`):** Disjoint write sets; report out-of-set mirrors to parent; run full
  gates once at the barrier; isolate concurrent sessions in `wt/<slug>` worktrees (`scripts/wt.sh`).
- **Anti-hang (`P-ANTI-HANG`):** Bound commands with OS `timeout` + `NotificationTimeoutSeconds`, pass
  `--test-force-exit --test-timeout=...` to direct `node --test`, use `t.after(...)`, set a subagent watchdog timer.
- **Convergence (`P-CONVERGENCE`):** After 2 consecutive defect passes in one subsystem, stop patching, establish the
  root invariant, refactor centrally, run one diff-scoped check, then full verify.
- **Test pillars (`M-*`):** `M-HOST-UI-RESOLUTION` (`tests/helpers/stratomicon_ui.mjs`), `M-PATH-EDGE-TESTS`,
  `M-DELIM-INJECT-TESTS`, `M-ADAPTER-TESTS`, `M-SHELL-LIFECYCLE-TESTS`, `M-PACKAGE-PARITY-TESTS`.

| Authoritative Source | Scope |
| :--- | :--- |
| `.agents/skills/javascript-standards/SKILL.md` | Vanilla ES-module JS standards (activate for all `.js`/`.mjs` work). |
| `docs/architecture.md` | Desktop scope, data/UI flow diagram, layer boundaries, packaging bounds. |
| `docs/codebase-map.md` | Complete module/script/test inventory and vertical-slice checklists. |
| `docs/specs/plugin-contract.md` | Normative manifest, config schema, path security, Tile App Shell UI. |
| `docs/specs/stratomicon-host-api-extensions.md` | `context.systemFs`, `windowShell`, `context.ui`, clipboard, thumbnails. |
| `docs/guides/development.md` | Prerequisites, verification CLI flags, dev mode, packaging, manual QA. |
| `stratomicon-files.code-workspace` | Editor hygiene, exclusions, tasks, launch configs (sync on script/test edits). |

- **Open boundaries:** None (`ADR 0001` through `ADR 0007` resolved). Never freeze new architectural or host-boundary
  changes without explicit user confirmation recorded in `docs/decisions/`.
