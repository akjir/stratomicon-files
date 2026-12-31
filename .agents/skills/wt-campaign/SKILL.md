---
name: wt-campaign
description: >-
  Executes decomposed multi-package tasks as sequential wt/<slug> worktrees (/wt-task + /wt-merge)
  with OOM-isolated gates. Trigger: /wt-campaign [<goal or plan>].
---

# Autonomous Multi-Package Worktree Workflow (`/wt-campaign`)

Trigger: `/wt-campaign [<goal or plan>]` or escalation from `/wt-task` Step 2 (`2..=6` packages).
Orchestrates [wt-task](../wt-task/SKILL.md) and [wt-merge](../wt-merge/SKILL.md) Mode 3 sequentially
using [autonomous-campaign](../autonomous-campaign/SKILL.md) and
[wave-blueprints.md](../autonomous-campaign/references/wave-blueprints.md) wave/OOM discipline.

## 1. Authorization & Guardrails
- **One-shot approval gate:** Present `Package 1..N` (DAG order, scope, risks, verification) once
  and wait for approval. Skip ONLY if already approved (e.g. from `/wt-task` plan review).
- **Scoped Git auth:** Authorizes local `wt/<pkg-slug>` commits and local `/wt-merge <pkg-slug>`
  landings onto `main` (with `bump-versions.py --staged --apply` on production changes). NEVER run
  `git push` unless explicitly requested.
- **Hard boundaries (`AGENTS.md`):** External origin, zero WASM/npm, acyclic DAG, 100% DOM-free
  `ui/domain/`, `../stratomicon` read-only, `rulesets/config.nom` `0.1.0`, no bumps inside `wt/<slug>`.
- **OOM & anti-hang:** Wrap heavy `node --test` and `./scripts/verify.sh` calls in
  `systemd-run --user --scope -p MemoryMax=4G -- timeout ...` with `NotificationTimeoutSeconds`.
  Project DOM/cyclic objects to primitives before `node:assert/strict` assertions.
- **`WTC:` titles:** Pass `--prefix WTC` on `scripts/wt.sh title` (`analyze` -> `WTC: ANALYZE: <Title>`,
  `draft` -> `WTC: DRAFT: <Title>`, `building` -> `WTC: BUILDING: <Title>`, `review` ->
  `WTC: REVIEW: <Title>`, `merging` -> `WTC: MERGING: <Title>`, `clear` -> `<Title>` with zero open
  worktrees).
- **Convergence (`P-CONVERGENCE`):** Max `2` audit-fix or merge-repair passes. On `2` failures or
  unapproved design/security/dependency choices: `scripts/wt.sh rollback-main`, keep `wt/<pkg-slug>`,
  run `scripts/wt.sh title review --prefix WTC --slug <pkg-slug>` (`WTC: REVIEW: <Title>`), and
  report the blocker (on user decision/resume, switch back to
  `title building --prefix WTC --slug <pkg-slug>`).

## 2. Phase 0: Preflight & Decomposition
1. **Title first:** `scripts/wt.sh title analyze --prefix WTC --fallback "<campaign title>"`
   (upgrades `WT:*` -> `WTC: ANALYZE:`). On cancel before packages start, run `title clear` (or
   `discard <initial-slug>`).
2. **Preflight:** Verify clean `main`, `scripts/wt.sh list`,
   `systemd-run --user --scope -p MemoryMax=512M -- true`, and load domain skills.
3. **Escalation from `/wt-task`:** Reuse an empty initial worktree as Package 1 if slug/base match;
   else `scripts/wt.sh discard <initial-slug>` and immediately re-arm `title analyze --prefix WTC`
   (or `title building --prefix WTC` if already approved).
4. **Decompose & draft approval (`2..=6` packages):** Order strictly by ES-module DAG (`ui/domain/` &
   contracts -> `ui/adapters/` -> `ui/ops/` & `ui/views/` -> `ui/shell/`, `ui/entries/`, `scripts/`,
   docs/skills) with kebab-case slugs and pinned contracts. Run `scripts/wt.sh title draft --prefix WTC`
   (`WTC: DRAFT: <Title>`) before presenting the breakdown (loop `analyze` <-> `draft` on revisions;
   skip `draft` pause only when already approved after `/wt-task` plan review). Publish `update_steps`.

## 3. Sequential Package Loop (`Package 1` -> `Package N`)
Land each package on `main` before starting the next:
1. **Mark building & create:** Run `scripts/wt.sh title building --prefix WTC --fallback "<Pkg>"`
   (`WTC: BUILDING: <Title>`) and `scripts/wt.sh create <pkg-slug> --prefix WTC --state building`
   from clean `main`.
2. **Implement (TDD):** Direct in `<worktree>` or `2..=3` disjoint `self` subagents per
   [wave-blueprints.md](../autonomous-campaign/references/wave-blueprints.md) (`7-10 min` watchdog ->
   `send_message` wrap-up -> kill -> reconcile cross-boundary notes). Run one OOM-capped barrier in a
   separate turn after edits:
   ```bash
   cd "<worktree>" && systemd-run --user --scope -p MemoryMax=4G -- \
     timeout 180 bash scripts/verify.sh --changed --since main
   ```
3. **Commit 1 & Audit:** Follow [wt-task](../wt-task/SKILL.md) Steps 4-6 (staging guard in
   [commit/SKILL.md](../commit/SKILL.md) Section 4, `check-rules.py --audit-diff main...HEAD --json`,
   max `2` fix rounds, conditional Auto-Commit 2; keep `WTC: BUILDING:` until local merge).
4. **Local Merge:** Follow [wt-merge](../wt-merge/SKILL.md) Mode 3 without `push` (inside the
   autonomous campaign loop, skip Mode 3's `--require-review` gate and pass `--prefix WTC` on
   `title merging`/`review`: `title merging --prefix WTC --slug <pkg-slug>` -> `merge-squash` ->
   `bump-versions.py --staged [--apply]` (separate turn) -> OOM-capped `--changed --mode merge` ->
   commit on `main` -> `cleanup <pkg-slug>`).
5. **Re-arm & advance:** Re-arm `scripts/wt.sh title building --prefix WTC` right after `cleanup`
   (covers next package and Step 5 final gate) and mark the package `done` in `update_steps`.

## 4. Final Package Docs, Workspace & Skills Sync
Before committing the final package: check `wc -c AGENTS.md` (soft `< 12 KB`, hard `< 24,000` B),
`wc -l README.md` (`< 130`L), `bump-versions.py --check --json`, `impact-scope.py --verify-coverage`,
`check-rules.py`, and grep removed/renamed paths; sync per [update-documentation](../update-documentation/SKILL.md).

## 5. Final Full Gate & Report (Clean `main`)
1. Verify `manage_subagents list`, `manage_task list`, and `scripts/wt.sh list` are empty.
2. Run OOM-capped full gate:
   ```bash
   systemd-run --user --scope -p MemoryMax=4G -- timeout 300 bash scripts/verify.sh --full --timing
   python3 -B scripts/impact-scope.py --verify-coverage && git diff --check && git status -sb
   ```
3. Write `campaign_report.md` artifact, run `scripts/wt.sh title clear`, mark `update_steps` `done`,
   and note `main` is clean and ready for `git push origin main`.
