---
name: stratomicon-files-dev-workflow
description: >-
  TDD development, packaging, local vault deploy, and host-contract checks for external
  STRAT-PLUGIN 0.5.0 Stratomicon Files.
---

# Stratomicon Files Development Workflow

Enforce `AGENTS.md` and [javascript-standards](../javascript-standards/SKILL.md) for `.js`/`.mjs`.
Load on demand:
- [references/host-sandbox-and-clipboard.md](references/host-sandbox-and-clipboard.md): iframe mounts,
  `plugin-bridge/1`, `STRAT-PLUGIN-023`/`024`/`025`, File handling, thumbnail restore, sandbox tests.
- [references/scripts-and-verification.md](references/scripts-and-verification.md): `scripts/*`,
  `tests/scripts/*`, CI, `stratomicon-files.code-workspace`, and cross-OS verification.

## 1. Orientation & Host Boundary
- Use `AGENTS.md` (Command Cheat Sheet, Task-to-File Routing, Gotchas), `docs/codebase-map.md`,
  `docs/architecture.md`, and `docs/specs/stratomicon-host-api-extensions.md`; range-read large files.
- **Read-only `../stratomicon` boundary:** Inspect `../stratomicon` (`frontend/{plugin-host,shell,shared,styles}/`,
  `plugins/core/app-docs/ui/`, `types/frontend/`, `crates/`) read-only to separate plugin bugs from
  host gaps. Never edit `../stratomicon`; exhaust plugin fixes first and cite file:line proof if
  host changes are required.
- **Core invariants:** Acyclic DAG, 100% DOM-free `ui/domain/` (`file_browser_transfer_hit_test.js`
  in `ui/shell/`; enforced by `check-rules.py` & `tests/architecture_optimization.test.mjs`), isolated
  `files_settings_entry.js`, zero WASM/npm/build (`P-MINIMAL-DEPS`), fallback parity for optional
  controllers (`clipboard = null`), and virtualizer reuse safety (`setTotalCount` toggle,
  `globalObject` check, `virtualMountedByIndex` drain).
- **Upstream skill sync (`../stratomicon/.agents/skills/`):** Inspect read-only (plus `git -C ../stratomicon`
  status/log/diff). Sync `javascript-standards` (keep `tests/helpers/mock_dom.mjs`), adapt project
  skills to external zero-Rust boundaries (`bump-versions.py`, `rulesets/config.nom` `0.1.0`,
  `jsconfig.json`, `../stratomicon-files-wt/<slug>`), and **skip BOTH `rust-standards` and
  `nom-spec-workflow`**.

## 2. TDD Cycle (`P-TDD-FIRST`, `P-ANTI-HANG`)
1. **Baseline:** Check callers (`python3 -B scripts/impact-scope.py --reverse-deps <path> --json`),
   run `./scripts/verify.sh --paths <files...>` (or `--changed`), and `tsc --noEmit -p jsconfig.json`
   (never `npx tsc`). Always set `NotificationTimeoutSeconds`.
2. **Red (`P-TEST-MIRROR`):** Add mirrored tests with `t.after(...)` cleanup covering `M-*` suites
   (`AGENTS.md`). Destructure `const { windowId } = harness.mountWindow()` in `tests/helpers/mock_dom.mjs`.
   Project DOM/cyclic objects to primitives before `node:assert/strict` assertions; treat
   `Interrupted while running` stalls as OOM/`myersDiff` candidates.
3. **Green:** Minimal ES-module code per `AGENTS.md` Gotchas and
   [references/host-sandbox-and-clipboard.md](references/host-sandbox-and-clipboard.md). Under
   `strictNullChecks: false` (`jsconfig.json`), avoid boolean-literal JSDoc unions narrowed via
   `if (!result.ok)` (`TS2339`); prefer `{ error?: unknown, ok: boolean, value?: T }` or `"prop" in result`,
   and annotate `= null` defaults with `@param {T | null} [arg]`.
4. **Refactor & Waves:** Audit per `javascript-standards`; split only on clear boundaries (`>~800`L
   file / `>~300`L closure); re-run `--paths` in a separate turn. For parallel waves
   (`P-SUBAGENT-ISOLATION`), use disjoint `Write Set`s, watchdogs, cross-boundary handoffs (`types/`,
   CSS, `EXPECTED_RUNTIME_FILES`, docs) reconciled before `tsc`, and one barrier `./scripts/verify.sh`.
5. **Sync & Verify:** Apply [update-documentation](../update-documentation/SKILL.md) (and
   [changelog-updater](../changelog-updater/SKILL.md) if applicable), then `./scripts/verify.sh --changed --mode merge`
   (or `--push`/`--full`). Never bump `plugin.nom` during dev (commit-time only via [commit](../commit/SKILL.md)).

## 3. Deploying `.nomp` to Active Local Vault
1. Resolve active vault from `~/.local/share/stratomicon/config.nom` (`vaults.active_id` -> `vault <id>`).
2. Pack `dist/plugins/stratomicon-files-<version>.nomp` via `./scripts/pack-plugin.sh`.
3. Copy to `<vault>/.stratomicon/plugins/` and confirm parity with `sha256sum`.
4. Note that a changed SHA-256 requires re-approving host permissions under **Settings -> Plugins**.
