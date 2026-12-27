---
name: stratomicon-files-dev-workflow
description: Develops, builds, packages, and tests the external Stratomicon Files plugin (zero-WASM STRAT-PLUGIN 0.4.0 vanilla ES-module Tile App Shell UI) using Red-Green-Refactor TDD, sibling host contract checks, and AGENTS.md invariants.
---

# Stratomicon Files Development Workflow

Enforce `AGENTS.md` and **`javascript-standards`** (`.agents/skills/javascript-standards/SKILL.md`) for all `.js`/`.mjs` work.

## 1. Orientation & Host Boundary Checks
- Check `docs/codebase-map.md`, `docs/architecture.md`, and `docs/specs/stratomicon-host-api-extensions.md` first for module boundaries; range-read large files (`P-FILE-SIZE`).
- When debugging iframe layout, Settings surfaces, `plugin-bridge/1` RPCs, or `Settings -> File handling` routing, inspect the sibling `../stratomicon` repository read-only (`frontend/plugin-host/`, `frontend/shell/file_routing.js`, `frontend/styles/`, `crates/`) to separate plugin bugs from host gaps. Never modify `../stratomicon` from this repo; provide a targeted Stratomicon Core prompt when host changes are required.
- Preserve the unidirectional ES-module DAG (`0` circular SCCs across `ui/`), zero WASM, zero runtime npm dependencies, and zero frontend build step (`P-MINIMAL-DEPS`).
- Scripts: `./scripts/verify.sh --fast` (inner TDD loop), `./scripts/verify.sh` (full rules, `.nomp` pack, Node tests, and `tsc --noEmit`), `./scripts/pack-plugin.sh` (deterministic `.nomp` archive).

## 2. TDD Cycle (`P-TDD-FIRST`)
1. **Baseline:** Verify the targeted suite (`node --test tests/<suite>.test.mjs` or `./scripts/verify.sh --fast`).
2. **Red (`P-TEST-MIRROR`):** Add or update mirrored tests per `javascript-standards` Sec 5 and `AGENTS.md` Sec 4 (`M-HOST-UI-RESOLUTION`, `M-PATH-EDGE-TESTS`, `M-DELIM-INJECT-TESTS`, `M-ADAPTER-TESTS`, `M-SHELL-LIFECYCLE-TESTS`, `M-PACKAGE-PARITY-TESTS`); confirm failure.
3. **Green:** Implement minimal vanilla ES-module code enforcing `context.ui` safe-DOM builders, `ui/fs_adapter.js` host mediation (`Settings -> File handling` via `shell.openVaultFile` / optional `shell.openSystemFile` before `systemFs.openWithApp`), Sentence case UI, reactive `core:*` updates, `dispose()`/`AbortController` guards, and `context.log` diagnostics.
4. **Refactor:** Audit against `javascript-standards` (load `references/` for DOM/security/async). Review domain/UI splits only if a prod file >~800L or JS closure >~300L.
5. **Parallel Waves (`P-SUBAGENT-ISOLATION`):** Disjoint `Write Set`s per write subagent; verify assigned targets per subagent, then run full gates once at the wave barrier.
6. **Sync & Verify:** Apply `update-documentation` (and `changelog-updater` only when `CHANGELOG.md` applies), then run `./scripts/verify.sh`.
