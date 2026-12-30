---
name: autonomous-campaign
description: Executes a time-boxed, zero-question autonomous multi-agent campaign across Stratomicon Files to optimize architecture, performance/memory, UI usability/coherence, stability, security, provable bugs, documentation, and skills with OOM-isolated barriers and full verification. Triggered by /autonomous-campaign [hours=<H>] [scope=<all|domain|adapters|ops|views|shell|scripts|path...>] or requests for long-running unattended multi-agent optimization runs.
---

# Autonomous Multi-Agent Campaign Workflow (`/autonomous-campaign`)

Trigger: `/autonomous-campaign [hours=<H>] [scope=<all|domain|adapters|ops|views|shell|scripts|path...>]` or any user request for a long-running, unattended, multi-goal improvement run with no follow-up questions and a strict time cap.

Load [references/wave-blueprints.md](references/wave-blueprints.md) before dispatching subagents for ready-to-use 6-slice audit partitions, disjoint ES-module/script write sets, subagent guardrails, and barrier commands.

## 1. Non-Negotiable Autonomous Boundaries
- **Zero follow-up questions:** Never call `ask_question` or pause for approval. Decide autonomously in line with `AGENTS.md`, `javascript-standards`, `stratomicon-files-dev-workflow`, and `update-documentation`.
- **Hard project guardrails (steer around cleanly, never violate):**
  - Never modify `../stratomicon` (read-only host contract inspection only).
  - Keep `origin "external"`, zero WASM, zero runtime npm packages, and zero frontend build step (`P-MINIMAL-DEPS`).
  - Preserve the unidirectional ES-module DAG (`0` circular SCCs across `ui/`), `ui/domain/` purity (`0` upward runtime imports), per-slot entrypoint isolation (`files-browser` vs `files-settings`), `STRAT-PLUGIN 0.5.0` manifest/ruleset contracts (`rulesets/config.nom` schema `0.1.0`), and `types/stratomicon-plugin-sdk.d.ts` parity with Stratomicon's SDK.
  - Never run `git commit`, `git push`, or `scripts/bump-versions.py --apply` unless the user explicitly authorized committing; leave a clean, verified working tree ready for `/commit`.
- **Crash and OOM blast-radius protection:** On Linux hosts sharing Antigravity's `OOMPolicy=stop` scope, wrap heavy commands in `systemd-run --user --scope -p MemoryMax=4G -- timeout ...` (`node --test`, `./scripts/verify.sh --full`). Never pass raw DOM/mock trees or cyclic graphs to `node:assert/strict` `equal`/`deepEqual`.
- **Bounded convergence (`P-CONVERGENCE`):** Cap audit-remediate execution to one main remediation pass plus one diff-scoped Pass 2 confirmation sweep. If 2 passes hit defects in the same subsystem, enforce one central root invariant instead of branching patches.

## 2. Time-Budget Allocation (Default `3h`, Strictly Enforced)
Record `START_EPOCH=$(date +%s)` in Phase 0 and track elapsed wall-clock time at every phase gate against budget `B` (default `3h`):

| Phase | Goal | Target Budget | Hard Cutoff Rule |
| :--- | :--- | :--- | :--- |
| 0. Preflight | Hardware, `systemd-run`, `node`/`tsc`/`strat-plugin`, baseline rules/`tsc`, dirty-tree check | `<= 3 min` | Abort if baseline is broken beyond quick triage |
| 1. Discovery Audit | 6 domain-scoped read-only `research` subagents across 6 goals | `<= 15%` (cap `8 min`) | Watchdog at `6 min` -> `60s` wrap-up `send_message` |
| 2. Synthesis | Deduplicate findings, pin cross-wave contracts, order waves | `<= 5%` | Skip low-value nitpicks and speculative rewrites |
| 3. Execution Waves | Disjoint TDD waves: Domain/Adapters -> Ops/Views/CSS -> Shell/Entries/Scripts | `<= 55%` | Stop starting new waves at `72%` of `B` |
| 4. Pass 2 Hardening | `--audit-diff`, 1-2 diff-only `research` verifiers, 1 fix sweep | `<= 12%` | Watchdog at `5 min`; max 1 targeted fix round |
| 5. Docs & Skills | Sync `docs/`, `AGENTS.md`, `README.md`, `stratomicon-files.code-workspace`, `.agents/skills/` | `<= 7%` | Run drift grep first; preserve byte/line caps |
| 6. Final Gate | `./scripts/verify.sh --full`, `impact-scope.py --verify-coverage`, report artifact | `<= 6%` | Must begin with at least `12 min` remaining |

If elapsed time reaches `70%` of `B` before a remaining execution wave starts, drop optional architectural splits and proceed directly to Phase 4 -> Phase 5 -> Phase 6 so the campaign always finishes verified before the deadline.

## 3. Seven-Phase Execution Procedure

### Phase 0: Preflight and Baseline
1. Load `javascript-standards`, `stratomicon-files-dev-workflow`, `update-documentation`, and `changelog-updater`, plus `docs/codebase-map.md`.
2. In one command, check: `date +%s`, `nproc`, `free -h`, `systemd-run --user --scope -p MemoryMax=512M -- true`, `node --version`, `tsc --version`, `git status -sb`, `git log -n 10 --oneline`, `wc -c AGENTS.md`, `python3 -B scripts/check-rules.py`, and `tsc --noEmit -p jsconfig.json`.
3. If the working tree already has uncommitted edits, record `git diff --name-only` as baseline paths so you never overwrite unrelated user work and can distinguish campaign diffs cleanly.
4. Publish the campaign checklist via `update_steps`.

### Phase 1: Parallel Domain-Scoped Discovery Audit
1. Partition the target scope into up to 6 balanced domain slices (see [references/wave-blueprints.md](references/wave-blueprints.md) Sec 1) instead of spawning one agent per file.
2. Launch parallel read-only `research` subagents (`Model: "inherit"`) covering all 6 goals: (1) Architecture, (2) Performance & memory, (3) UI usability/responsiveness/visual coherence, (4) Stability, (5) Security, (6) Provable bugs.
3. Cap each auditor to its top `12-15` line-verified findings (`[BUG|SECURITY|STABILITY|PERF|UI|ARCH] <path>:<lines> | proof | fix + test`) with zero nitpicks.
4. Set a `6 min` `schedule` watchdog. On expiry, send a `send_message` instructing still-scanning auditors to emit already-verified findings within `60s`, then kill finished subagents immediately as they complete.

### Phase 2: Synthesis and Cross-Wave Contract Pinning
1. Prioritize verified findings in order: Security -> Provable Bugs -> Stability -> Performance & Memory -> UI Usability/Coherence -> Cohesive Architecture Splits (splitting only genuine multi-responsibility monoliths `>~800`L prod / `>~300`L JS closure, never arbitrary line splits).
2. Pin every cross-wave shared contract explicitly before launching writers:
   - Exact exported helper/state signatures in `ui/domain/` and `ui/adapters/` consumed by `ui/ops/`, `ui/views/`, and `ui/shell/`.
   - Exact `.sf-*` CSS classes, Tier 2 tokens, or `types/stratomicon-files-local.d.ts` ambient shapes relied on across waves.
   - Any runtime file additions or removals requiring `EXPECTED_RUNTIME_FILES` updates in `tests/package_parity.test.mjs` and `docs/codebase-map.md`.

### Phase 3: Sequenced Disjoint Execution Waves (Strict TDD)
Execute waves sequentially by ES-module DAG dependency order so downstream tests run against verified upstream contracts, with parallel disjoint `self` subagents inside each wave (see [references/wave-blueprints.md](references/wave-blueprints.md) Sec 2-3):
1. **Wave 1 (Domain & Adapters, 2 disjoint subagents):**
   - `1A`: `ui/domain/**` + matching domain/model/virtualizer/workspace/navigation tests.
   - `1B`: `ui/adapters/**` + `tests/fs_adapter.test.mjs`.
   - **Wave 1 Barrier (parent):** Kill completed subagents, reconcile cross-boundary notes (`types/`, shared constants), and run memory-capped `check-rules.py`, `tsc --noEmit -p jsconfig.json`, and impacted `node --test` suites.
2. **Wave 2 (Ops, Views & CSS, 2-3 disjoint subagents):**
   - `2A`: `ui/ops/**` + matching ops/jobs/transfer/clipboard/thumbnails/batch-rename tests.
   - `2B`: `ui/views/**` + `ui/stratomicon-files.css` + matching views/menus/context-menu/compress-dialog tests.
   - **Wave 2 Barrier (parent):** Reconcile cross-boundary notes, then run memory-capped `check-rules.py`, `tsc --noEmit -p jsconfig.json`, and all `tests/*.test.mjs` suites.
3. **Wave 3 (Shell, Entrypoints, Manifest & Tooling, 2 disjoint subagents):**
   - `3A`: `ui/shell/**`, `ui/entries/**`, `ui/stratomicon-files.js`, `plugin.nom`, `rulesets/config.nom` + matching shell/lifecycle/workspace-state/iframe-sandbox/architecture tests.
   - `3B`: `scripts/**`, `tests/scripts/**`, `tests/package_parity.test.mjs` (when tooling/packaging findings apply).
   - **Wave 3 Barrier (parent):** Reconcile cross-boundary items (`EXPECTED_RUNTIME_FILES`, `types/`), then run memory-capped `check-rules.py`, `tsc --noEmit -p jsconfig.json`, all `tests/*.test.mjs` suites, Python script suites, and `python3 -B scripts/impact-scope.py --verify-coverage`.

### Phase 4: Pass 2 Diff-Scoped Hardening
1. Run `python3 -B scripts/check-rules.py --audit-diff HEAD` (or against recorded baseline ref) and inspect every emitted cue.
2. Spawn 1-2 time-capped (`5 min` watchdog) read-only `research` verifiers inspecting ONLY the campaign's `git diff` strictly for provable Security, Stability, Concurrency, Disposal, or Regression defects (zero nitpicks).
3. Apply one surgical fix + regression-test sweep for all confirmed Pass 2 defects and verify touched targets. Do not run a third full rescan (`P-CONVERGENCE`).

### Phase 5: Documentation, Workspace Config, and Skills Sync
1. Run an automated drift grep across `AGENTS.md`, `README.md`, `docs/`, `.agents/`, and `stratomicon-files.code-workspace` for stale runtime file counts (`ui/`), split or deleted module paths, and `tests/package_parity.test.mjs` parity.
2. Update `AGENTS.md` (keep `< 24,000` bytes), `README.md` (keep `< 130` lines), `docs/{architecture,codebase-map}.md`, touched `docs/specs/*.md` and `docs/guides/*.md`, `stratomicon-files.code-workspace`, and `.agents/skills/**` (encoding genuinely reusable engineering invariants without bloating `AGENTS.md`; zero premature `plugin.nom` version bumps).
3. Apply `changelog-updater` only if root `CHANGELOG.md` exists and user-visible behavior changed vs the latest release tag.

### Phase 6: Final Full Verification Gate and Report
1. Confirm `manage_subagents list` is empty and `manage_task list` has no active timers.
2. Run the full verification gate inside `systemd-run --user --scope -p MemoryMax=4G`:
   - `./scripts/verify.sh --full`
   - `python3 -B scripts/impact-scope.py --verify-coverage`
   - `git diff --check` and `git status -sb` (confirm zero build artifacts, zero stray `.nomp`, zero stray `__pycache__`)
3. Write a concise structured `campaign_report.md` artifact grouped by all 6 goals, Docs/Skills updates, and the exact verification table, mark all checklist steps `done`, and deliver a brief factual final summary noting the working tree is ready for `/commit`.
