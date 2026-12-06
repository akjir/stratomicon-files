---
name: plugin-dev-workflow
description: Develops, builds, packages, and tests the external Stratomicon File Browser plugin (Rust WASM guest + vanilla App Shell UI) using Red-Green-Refactor TDD and AGENTS.md invariants.
---

# External Plugin Development Workflow

Enforce `AGENTS.md`, **`rust-standards`** (`.agents/skills/rust-standards/SKILL.md`) for `.rs`, and **`javascript-standards`** (`.agents/skills/javascript-standards/SKILL.md`) for `.js`/`.mjs`.

## 1. Orientation & Boundaries
- Verify upstream Stratomicon host contracts in `../stratomicon/docs/` (`specs/plugin-package.md`, `specs/ui-framework.md`, `guides/plugins.md`, `frontend/contracts.d.ts`) before introducing new Shell slots, permissions, or transport calls; range-read large files (`P-FILE-SIZE`).
- Preserve the unidirectional DAG (`wasm/` pure file-operation domain modules -> `wasm/` ABI shim; `ui/` pure helpers -> Shell UI entrypoint) and zero direct host I/O in `wasm/` or `ui/` (`P-IO-ISOLATION`, `P-TRANSPORT-BOUNDARY`). Ask the user before adding dependencies (`P-MINIMAL-DEPS`).
- Scripts (when scaffolded): `scripts/verify.sh` (`--fast` for inner loop; default full gates), `scripts/build-wasm.sh` (compile `wasm32-unknown-unknown` release artifact to package root), `scripts/pack-plugin.sh` (or `../stratomicon/scripts/pack-plugin.sh .` for `.nomp` archive packaging).

## 2. TDD Cycle (`P-TDD-FIRST`)
1. **Baseline:** Verify the targeted suite (`cargo test --manifest-path wasm/Cargo.toml` or `node --test tests/<suite>.test.mjs`).
2. **Red (`P-TEST-MIRROR`):** Add or update mirrored tests (no line caps) per `rust-standards` Sec 6, `javascript-standards` Sec 5, and `AGENTS.md` Sec 6 `M-*` (`M-WASM-ABI-TESTS`, `M-FILE-OP-TESTS`, `M-SHELL-UI-TESTS`, `M-PACKAGE-PARITY-TESTS`); confirm failure.
3. **Green:** Implement minimal code enforcing language standards, WASM ABI v1 bounds (`5_000_000` fuel, `16 MiB` memory, `8 MiB` input, `1 MiB` output), host-mediated `context.transport`/`context.files`/`context.config` boundaries, `AbortController`/vault-switch/plugin-unload guards, Sentence case UI, and `context.log` diagnostic events.
4. **Refactor:** Audit against `rust-standards`/`javascript-standards` (load `references/` for hot paths, memory bounds, DOM/async). Review domain/UI splits only if a prod file >~800L or JS closure >~300L (never arbitrary line splits).
5. **Parallel Waves (`P-SUBAGENT-ISOLATION`):** Disjoint `Write Set`s per write subagent; verify assigned targets per subagent, then run full gates once at wave barrier.
6. **Sync & Verify:** Rebuild the `.wasm` artifact whenever `wasm/` changes, apply `update-documentation` and `changelog-updater` (skip `CHANGELOG.md` if absent/internal/unreleased fix), then run `scripts/verify.sh` (or the Cargo + Node verification gates in `AGENTS.md` Sec 6).
