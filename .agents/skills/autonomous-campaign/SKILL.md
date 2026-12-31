---
name: autonomous-campaign
description: >-
  Time-boxed, zero-question multi-agent optimization campaign across Stratomicon Files with
  OOM-isolated verification. Trigger: /autonomous-campaign [hours=<H>] [scope=<...>].
---

# Autonomous Multi-Agent Campaign Workflow (`/autonomous-campaign`)

Trigger: `/autonomous-campaign [hours=<H>] [scope=<all|domain|adapters|ops|views|shell|scripts|path...>]`
or unattended, time-boxed, multi-goal optimization requests. Load
[references/wave-blueprints.md](references/wave-blueprints.md) before dispatching subagents.

## 1. Autonomous Boundaries
- **Zero follow-up questions:** Decide autonomously per `AGENTS.md`,
  [javascript-standards](../javascript-standards/SKILL.md),
  [stratomicon-files-dev-workflow](../stratomicon-files-dev-workflow/SKILL.md), and
  [update-documentation](../update-documentation/SKILL.md).
- **Hard guardrails (`AGENTS.md`):** Never edit `../stratomicon`; preserve `origin "external"`, zero
  WASM/npm/build step, acyclic DAG, 100% DOM-free `ui/domain/`, isolated `files-settings`,
  `rulesets/config.nom` `0.1.0`, and SDK `.d.ts` parity. Never `git commit`, `git push`, or run
  `bump-versions.py --apply` unless authorized; leave a verified tree ready for `/commit`.
- **OOM & anti-hang:** On Linux (`OOMPolicy=stop`), wrap `node --test` and `./scripts/verify.sh` in
  `systemd-run --user --scope -p MemoryMax=4G -- timeout ...` + `NotificationTimeoutSeconds`. Project
  DOM/cyclic objects to primitives before `node:assert/strict` assertions.
- **Convergence (`P-CONVERGENCE`):** 1 main remediation pass + 1 diff-scoped Pass 2 sweep; 2 hits
  in the same subsystem -> enforce one root invariant.

## 2. Time-Budget Allocation (Default `3h`)
Record `START_EPOCH=$(date +%s)` in Phase 0 and check elapsed wall time at each phase gate vs `B`:

| Phase | Goal | Budget | Hard Cutoff |
| :--- | :--- | :--- | :--- |
| 0. Preflight | Toolchain, `systemd-run`, baseline `check-rules`/`tsc` | `<= 3 min` | Abort on broken baseline |
| 1. Discovery | 6 read-only `research` slices (6 goals) | `<= 15%` (`8 min` cap) | `6 min` watchdog -> `60s` wrap-up |
| 2. Synthesis | Deduplicate, pin cross-wave contracts, order waves | `<= 5%` | Skip nitpicks / speculative rewrites |
| 3. Execution | Disjoint TDD waves along ES-module DAG | `<= 55%` | Stop new waves at `72%` of `B` |
| 4. Hardening | `--audit-diff --json`, 1-2 diff verifiers, 1 fix sweep | `<= 12%` | `5 min` watchdog; max 1 fix round |
| 5. Docs/Skills | Sync docs, `AGENTS.md`, workspace config, skills | `<= 7%` | Drift check first; keep caps |
| 6. Final Gate | `./scripts/verify.sh --full --timing`, report artifact | `<= 6%` | Start with `>= 12 min` left |

At `70%` of `B` before a remaining wave, drop optional splits and jump to Phase 4 -> 5 -> 6.

## 3. Seven-Phase Execution Procedure
- **Phase 0 (Preflight):** Load domain skills + `docs/codebase-map.md`. Check `date +%s`, `nproc`,
  `free -h`, `systemd-run --user --scope -p MemoryMax=512M -- true`, `node`/`tsc`, `git status -sb`,
  `git log -n 10 --oneline`, `wc -c AGENTS.md`, `check-rules.py`, and `tsc --noEmit -p jsconfig.json`.
  Record pre-existing `git diff --name-only` paths; publish `update_steps`. When the request includes
  a quantitative performance target, write a deterministic `scratch/perf_bench.mjs` and capture
  baseline hot-path and script timings before any edits.
- **Phase 1 (Discovery Audit):** Launch up to 6 `research` subagents (`Model: "inherit"`) per
  [wave-blueprints.md](references/wave-blueprints.md) Sec 1 across 6 goals: (1) Architecture,
  (2) Perf/memory, (3) UI usability/coherence, (4) Stability, (5) Security, (6) Provable bugs. Cap
  each to `12-15` verified findings (`[TAG] <path>:<lines> | proof | fix + test`). Set `6 min`
  `schedule` watchdog -> `60s` wrap-up `send_message` -> kill finished subagents.
  When docs/skills/Agent-DX simplification is in scope, add a 7th read-only slice mapping cross-file
  duplication and every script/test assertion pinning doc strings (`VERSION_MIRRORS`, workspace).
- **Phase 2 (Synthesis):** Prioritize Security -> Bugs -> Stability -> Perf/Memory -> UI -> Cohesive
  splits (`>~800`L prod / `>~300`L closure). Pin shared `ui/domain/`/`ui/adapters/` exports, `.sf-*`
  CSS/Tier 2 tokens, `types/stratomicon-files-local.d.ts`, and `EXPECTED_RUNTIME_FILES`. Grep
  `tests/` for synchronous call sites before converting any view/modal to async dynamic `import()`,
  and assign `EXPECTED_RUNTIME_FILES` reconciliation for moved `ui/` files to the parent barrier.
- **Phase 3 (Disjoint Execution Waves, TDD):** Run sequentially with parallel disjoint `self`
  subagents inside each wave ([wave-blueprints.md](references/wave-blueprints.md) Sec 2-3):
  1. **Wave 1:** `1A` (`ui/domain/**`) + `1B` (`ui/adapters/**`) -> parent barrier.
  2. **Wave 2:** `2A` (`ui/ops/**`) + `2B` (`ui/views/**`, CSS) -> parent barrier.
  3. **Wave 3:** `3A` (`ui/shell/**`, `ui/entries/**`, `ui/stratomicon-files.js`, manifest/ruleset)
     + `3B` (`scripts/**`, `tests/scripts/**`, `tests/package_parity.test.mjs`) -> parent barrier.
- **Phase 4 (Pass 2 Hardening):** Run `python3 -B scripts/check-rules.py --audit-diff HEAD --json`;
  launch 1-2 diff-only `research` verifiers (`5 min` watchdog) strictly for provable Security,
  Stability, Concurrency, Disposal, or Regression defects; apply 1 surgical fix + test sweep.
  When Phase 5 targets docs/skills only (`AGENTS.md`, `README.md`, `docs/**`, `.agents/skills/**`),
  Phase 4 (`ui/**` + `scripts/**`) and Phase 5 have disjoint write sets and may run in parallel.
- **Phase 5 (Docs, Workspace & Skills Sync):** Check `wc -c AGENTS.md` (soft `< 12 KB`, hard
  `< 24,000` B), `wc -l README.md` (`< 130`L), `bump-versions.py --check --json`, and rename drift;
  sync docs, `stratomicon-files.code-workspace`, and `.agents/skills/` per `update-documentation`
  (plus `changelog-updater` if applicable).
- **Phase 6 (Final Full Gate & Report):** Verify empty `manage_subagents`/`manage_task`; run
  OOM-capped `./scripts/verify.sh --full --timing`, `impact-scope.py --verify-coverage`,
  `git diff --check`, `git status -sb`, and final `scratch/perf_bench.mjs` comparison; write
  `campaign_report.md`; mark `update_steps` `done`.
