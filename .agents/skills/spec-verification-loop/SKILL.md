---
name: spec-verification-loop
description: >-
  Bounded (max 5 iterations), single-agent, non-oscillating verification loop on Stratomicon Files
  specs/docs until 0 defects or hard abort. Trigger: /verify-spec <filepath>.
---

# Bounded Specification Verification Loop (`/verify-spec`)

Run on any spec (`docs/specs/*.md`, `docs/architecture.md`, design proposal) under `AGENTS.md`.

## 1. Hard Invariants
1. **Cap (`MAX_ITERATIONS = 5`):** Max 4 resolution passes + Audit Pass 5 (`defect_count > 0` on
   Pass 5 -> `ERR_CONVERGENCE_FAILED`). No background polling.
2. **Single-Agent:** Execute all reads, audits, and edits directly; NEVER call `invoke_subagent`.
3. **Evidence-Only:** Cite `[Target <file>:<lines>]` (+ `[Conflicting Source <file>:<lines>]`).
   Drop uncited claims, nitpicks, style preferences, and out-of-scope hypotheticals.
4. **`Decision Ledger`:** Keep valid defect-free choices. Log every resolution/user answer append-only:
   `[DECISION-XX | Iter N | LOCKED | <Section/Lines>]: <Committed rule and rationale>`
   Never question, reopen, or reverse any `LOCKED` entry.
5. **Circuit Breaker (`ERR_OSCILLATION_DETECTED`):** Abort at `iteration >= 2` if a `LOCKED` entry is
   reopened, a prior defect reappears, or `defect_count >= previous_defect_count`.
6. **Open Boundaries (`AGENTS.md` Sec 5):** Never silently freeze open areas without user confirmation.
7. **Version Mirrors:** Never bump `plugin.nom` or mirrors here (`scripts/bump-versions.py` runs
   strictly during `/commit` or `/wt-merge`).

## 2. Pre-Loop Alignment & Pillars
1. **Inspect:** Range-read target and baselines (`AGENTS.md`, `docs/architecture.md`, sibling specs,
   upstream Stratomicon contracts when referenced).
2. **Clarify:** If scope, baseline, premise, or an `AGENTS.md` Sec 5 open boundary is underspecified,
   ask FIRST and seed user answers as `LOCKED` before `Iteration 1`.
3. **Pillars:**
   - **Coherence:** Internal and baseline alignment across terms, host APIs, manifest, states, events.
   - **Defect-Freedom:** Technical/logical accuracy; zero broken refs, unreachable states, or rule violations.
   - **Completeness:** Deterministic sections, boundaries, `MAX_*` limits, error/security paths; zero `TBD`.

## 3. Loop (`Iteration 1` to `5`)
Init `iteration = 1`, `previous_defect_count = infinity`, `Decision Ledger`. Run without pauses:
1. **Audit & Filter:** Check the 3 pillars; drop items failing Invariants 3, 4, 6 -> `defect_count`.
2. **Gate:** `0` -> **Format A**. Invariant 5 tripped (`iteration >= 2`) -> **Format B**
   (`ERR_OSCILLATION_DETECTED`, no partial edits). `iteration == 5` and `> 0` -> **Format B**
   (`ERR_CONVERGENCE_FAILED`, no partial edits). Else -> Step 3.
3. **Resolve & Lock:** One definitive edit per defect by precedence: (1) user + `LOCKED`,
   (2) `AGENTS.md`, `docs/architecture.md`, sibling specs, (3) target goals, (4) simplest deterministic
   closure. Append to `Decision Ledger`, update `previous_defect_count`, increment `iteration`, repeat.

## 4. Output Formats
- **A (`CONVERGED (PASS)`):** `N / 5` iterations, Evaluated Scope, Iteration Log, Locked Decision Ledger.
- **B (`HARD ABORT`):** Error code, Unresolved Defects (`section, lines, pillar, details`), Root-Cause
  Analysis (*Conflicting Axioms*, *Missing Domain Premise*, *Cascade Effect*), Locked Decisions
  Preserved, and Required User Decision (`Option A` vs. `Option B`).
