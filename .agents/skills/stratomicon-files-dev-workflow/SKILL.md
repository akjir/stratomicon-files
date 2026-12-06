---
name: stratomicon-files-dev-workflow
description: Develops, builds, packages, and tests the external Stratomicon Files plugin (Rust WASM + vanilla App Shell UI) using Red-Green-Refactor TDD and AGENTS.md invariants.
---

# Stratomicon Files Development Workflow

Enforce `AGENTS.md`, **`rust-standards`** (`.agents/skills/rust-standards/SKILL.md`) for `.rs`, and **`javascript-standards`** (`.agents/skills/javascript-standards/SKILL.md`) for `.js`/`.mjs`.

## 1. Orientation & Scripts
- Check `docs/codebase-map.md` (when present) and `docs/architecture.md` first for module boundaries; range-read large files (`P-FILE-SIZE`).
- Preserve the unidirectional module DAG (`0` circular SCCs across `wasm/src/` and `ui/`), keep `wasm/` zero-dependency (`std`-only) and `ui/` vanilla ES modules with zero frontend build step; ask the user before adding dependencies (`P-MINIMAL-DEPS`).
- Scripts (once present): `scripts/verify.sh` (`--fast` for inner loop; default full gates), `scripts/build-wasm.sh` (builds `wasm32-unknown-unknown` release binary), `scripts/pack-plugin.sh` (deterministic `.nomp` archive).

## 2. TDD Cycle (`P-TDD-FIRST`)
1. **Baseline:** Verify the targeted suite (`cargo test --manifest-path wasm/Cargo.toml` or `node --test tests/<suite>.test.mjs`).
2. **Red (`P-TEST-MIRROR`):** Add or update mirrored tests (no line caps) per `rust-standards` Sec 6, `javascript-standards` Sec 5, and `AGENTS.md` Sec 5 `M-*` (`M-WASM-ABI-TESTS`, `M-PATH-EDGE-TESTS`, `M-DELIM-INJECT-TESTS`, `M-SHELL-LIFECYCLE-TESTS`, `M-PACKAGE-PARITY-TESTS`); confirm failure.
3. **Green:** Minimal implementation enforcing language standards, WASM-first file-operation logic, zero host imports in WASM ABI v1, isolated `unsafe` FFI shim only, thin `context.transport`/`context.files` UI mediation, Sentence case UI, reactive `core:*` updates, `dispose()`/`AbortController` guards, and `context.log` / WASM `"logs"` diagnostics.
4. **Refactor:** Audit against `rust-standards`/`javascript-standards` (load `references/` for hot paths, path security, DOM/async). Review domain/UI splits only if a prod file >~800L or JS closure >~300L (never arbitrary line splits).
5. **Parallel Waves (`P-SUBAGENT-ISOLATION`):** Disjoint `Write Set`s per write subagent; verify assigned targets per subagent, then run full verification gates once at the wave barrier.
6. **Sync & Verify:** Apply `update-documentation` and `changelog-updater` (skip `CHANGELOG.md` if absent, internal, or unreleased fix), rebuild the `.wasm` binary when `wasm/` changes, and run `scripts/verify.sh` (or the Rust + WASM + Node gates in `AGENTS.md` Sec 5).
