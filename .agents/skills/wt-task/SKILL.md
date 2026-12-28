---
name: wt-task
description: Executes a task inside an isolated local-only wt/<slug> Git branch and sibling worktree with user plan review, TDD implementation, verification, diff-scoped defect/optimization pass, and local worktree auto-commits. Triggered by /wt-task [<slug>] <task> or /wt-task continue <slug> <follow-up>.
---

# Isolated Worktree Task Workflow (`/wt-task`)

Trigger: `/wt-task [<slug>] <task>` or `/wt-task continue <slug> <follow-up>`.

Invoking `/wt-task` explicitly authorizes local-only auto-commits **exclusively** on the `wt/<slug>` branch inside its sibling worktree (`../stratomicon-files-wt/<slug>`).
- Never commit on `main` or any non-`wt/` branch.
- Never run `git push` on `wt/<slug>` and never set an upstream tracking branch.
- Never apply commit-time architectural minor version bumps (`0.X.0` -> `0.(X+1).0`) inside `/wt-task` unless the user explicitly instructs a target version jump; version bumps happen strictly when landing into `main` via `/wt-merge` (or `/commit`). Keep `rulesets/config.nom` independent schema version (`0.1.0`) untouched unless the schema changes (`AGENTS.md` Sec 1).
- **Conversation title lifecycle:** Keep the Antigravity conversation title synchronized via `scripts/wt.sh title` (`WT: <Title>` while active, `WT: MERGE: <Title>` once ready to merge, `WT: MERGE: RUN: <Title>` while `/wt-merge` runs, and `<Title>` when merged or discarded; silent no-op outside Antigravity).
- Run verification and test commands inside the worktree with an OS `timeout` and `NotificationTimeoutSeconds`.

## 1. Sync Conversation Title, Create Branch and Worktree (from Clean `main` HEAD)
- **Conversation title (always first, before any guard or worktree creation):** Immediately run `scripts/wt.sh title active --fallback "<concise task title>"` (adding `--slug <slug>` when invoked as `continue <slug> ...`). This ensures the conversation title shows `WT: <Title>` on every `/wt-task` start regardless of whether a worktree is created yet, and resets `WT: MERGE: <Title>` back to `WT: <Title>` on `continue`.
- **Question / clarification guard:** If the prompt only asks a question or describes no actionable repository change, answer or clarify first without creating a branch or worktree (keeping `WT: <Title>` on the conversation until resolved or cancelled via `scripts/wt.sh title clear`).
- **New task:** Derive a short lowercase kebab-case `<slug>` (`[a-z0-9._-]`, max 64 chars) or use the provided `<slug>`. Run `scripts/wt.sh create <slug>` to branch local-only `wt/<slug>` (`--no-track`) from the latest commit of `main` into `../stratomicon-files-wt/<slug>` and bind the current conversation ID to local `branch.wt/<slug>` config. Record `worktree` from stdout. Never modify the primary `main` checkout.
- **Follow-up (`continue <slug> <follow-up>`):** Run `scripts/wt.sh status <slug>` to resolve the existing `worktree`, confirm `wt/<slug>` exists, then proceed to Step 2 inside that worktree. If the follow-up is a narrow, unambiguous verification, typecheck, or test fix (1 to 3 files, zero architectural or UX choices), skip the Step 2 approval pause and proceed directly to Step 3.

## 2. Plan and Refine (User Approval Gate)
1. Inspect relevant code, specs, and tests strictly inside `<worktree>` (not the primary checkout, so unrelated uncommitted edits on `main` never leak into the plan). When inspecting the sibling `stratomicon` host repository read-only for host contracts, resolve `../stratomicon` relative to the primary checkout (`../../stratomicon` from `../stratomicon-files-wt/<slug>`).
2. Draft a concise implementation plan covering scope, affected files, invariants, TDD test plan, and open edge cases. If inspection reveals that a small prompt expands into a multi-module architectural feature alongside unrelated small fixes, explicitly offer splitting into separate `/wt-task` branches to limit conflict surface and context churn.
3. Present the plan to the user and **stop to wait for approval or refinements**. Do not edit code before explicit approval.
4. If the user cancels during plan review on a newly created empty worktree, run `scripts/wt.sh discard <slug>` so no orphan branch or directory remains (this also strips the `WT:` title prefix back to `<Title>`). If cancelled before any worktree was created, run `scripts/wt.sh title clear`.

## 3. Implement and Run Verification (TDD)
1. **Sync fresh base before first edit:** If `<worktree>` is clean with `0` commits ahead of base and `main` advanced during plan review (`git -C "<worktree>" rev-list --count HEAD..main` > 0), run `git -C "<worktree>" merge --ff-only main` and re-read any planned target files that changed in `HEAD..main` before editing.
2. Implement the approved plan strictly inside `<worktree>` following `AGENTS.md`, `stratomicon-files-dev-workflow` (`P-TDD-FIRST`), `javascript-standards`, and `update-documentation` (sync affected `docs/` and `stratomicon-files.code-workspace` when modules, contracts, scripts, tests, or exclusions change).
3. Never invoke test or verification commands in the same parallel tool turn as `edit_file` or `write_file`. For JS static type checks, run `tsc --noEmit -p jsconfig.json` directly (never `npx tsc`; the workspace has no `package.json`).
4. Iterate with `cd "<worktree>" && timeout 180 ./scripts/verify.sh --fast` (plus targeted `node --test tests/<suite>.test.mjs`). Before committing, run the full verification suite inside `<worktree>` (`tests/helpers/stratomicon_ui.mjs` automatically resolves Stratomicon's `stratomicon-ui` via `STRATOMICON_UI_PATH`, linked-worktree `.git`/`commondir` primary sibling, or `../../stratomicon`):
   ```bash
   cd "<worktree>" && timeout 180 ./scripts/verify.sh
   ```
   Fix all failures until green.

## 4. Auto-Commit 1 (Implementation)
1. Verify current branch in `<worktree>` equals `wt/<slug>`: `git -C "<worktree>" branch --show-current`. Abort if not `wt/<slug>`.
2. Stage with `git -C "<worktree>" add -A`, then inspect `git -C "<worktree>" status --short` and `git -C "<worktree>" diff --cached --stat`.
3. Enforce the staging guard from `.agents/skills/commit/SKILL.md` Step 4: abort immediately if any disposable build/package artifacts (`build/`, `dist/`, `__pycache__/`, `*.py[cod]`, `*.nomp`, `*.keystore`, `*.jks`) or local/secret files (`.stratomicon/`, `*.sqlite3`, vault or global `config.nom` outside `rulesets/`, `.env`, private keys, credentials) are staged.
4. Commit with a concise factual imperative English subject (`P-LANG-RULES`, no version-bump body): `git -C "<worktree>" commit -m "<subject>"`.

## 5. Audit Implementation for Verifiable Defects and Optimize
1. Inspect `git -C "<worktree>" diff main...HEAD` strictly scoped to files and hunks touched by the task (using three-dot merge-base syntax so concurrent commits on `main` do not pollute the diff; never run an unbounded repo-wide scan).
2. Check for verifiable defects (logic bugs, unhandled edge cases, missing regression tests, security/resource-leak/boundary violations, `AGENTS.md`/`javascript-standards`/`check-rules.py` violations, `.nomp` packaging parity) and concrete, measurable optimizations (avoidable allocations, DOM reflows, algorithmic complexity, redundant work). Reject speculative rewrites and scope expansion.
3. If any verifiable defects or concrete optimizations are found, apply minimal fixes, add/update tests proving each fix, and re-run full verification inside `<worktree>` (in a separate tool turn after edits complete):
   ```bash
   cd "<worktree>" && timeout 180 ./scripts/verify.sh
   ```

## 6. Auto-Commit 2 (Fixes and Optimizations, Conditional)
- If Step 5 produced zero file changes (`git -C "<worktree>" status --porcelain` is empty), skip Commit 2 (never create an empty commit).
- Otherwise, re-verify branch `wt/<slug>`, run `git -C "<worktree>" add -A` with the same Step 4 artifact/secret staging guard, and commit concisely (`git -C "<worktree>" commit -m "Fix and optimize <topic>"`).

## 7. Summary and Handoff
Confirm `git -C "<worktree>" status --short` is empty, run `scripts/wt.sh title ready --slug <slug>` to update the Antigravity conversation title to `WT: MERGE: <Title>`, then stop and report:
- Branch (`wt/<slug>`), worktree path, and base `main` commit
- Commits created (`git -C "<worktree>" log --oneline main..HEAD`)
- Changed files (`git -C "<worktree>" diff --stat main...HEAD`)
- Verifiable defects/optimizations addressed in Step 5 (or `none`)
- Verification commands passed
- Next steps: `/wt-merge <slug>` to squash-merge, version-bump, verify, commit on `main`, and clean up; `/wt-task continue <slug> <adjustment>` for follow-up edits; or `/wt-merge discard <slug>` to abort cleanly.
