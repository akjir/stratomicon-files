---
name: wt-task
description: >-
  Runs a task in an isolated local wt/<slug> worktree with plan review, TDD, scoped verify, 2-pass
  audit, and auto-commits. Trigger: /wt-task [<slug>] <task> | continue <slug> <follow-up>.
---

# Isolated Worktree Task Workflow (`/wt-task`)

Trigger: `/wt-task [<slug>] <task>` or `/wt-task continue <slug> <follow-up>`.

Authorizes local-only auto-commits **exclusively** on `wt/<slug>` inside `../stratomicon-files-wt/<slug>`:
- Never commit on `main` or non-`wt/` branches; never push `wt/<slug>` or set an upstream.
- Never apply commit-time minor version bumps inside `/wt-task` unless explicitly instructed (bumps
  happen on landing via `/wt-merge` or `/commit`). Keep `rulesets/config.nom` schema `0.1.0` untouched.
- Sync Antigravity titles via `scripts/wt.sh title` (`analyze` -> `WT: ANALYZE: <Title>`, `draft` ->
  `WT: DRAFT: <Title>`, `building` -> `WT: BUILDING: <Title>`, `review` -> `WT: REVIEW: <Title>`,
  `merging` -> `WT: MERGING: <Title>`, `clear` -> `<Title>`; silent no-op outside Antigravity).
- Delegate verification scope to `scripts/verify.sh --changed --since main` (or `--paths <files...>`
  for fast TDD loops) and check callers via `scripts/impact-scope.py --reverse-deps`. Always pass OS
  `timeout` and `NotificationTimeoutSeconds` (`P-ANTI-HANG`).

## 1. Sync Title, Create or Resume Worktree
1. **Title first:** Run `scripts/wt.sh title analyze --fallback "<task title>"` (`--slug <slug>` on
   `continue`, or `title building --slug <slug>` when `continue` skips the approval pause) before any
   guard or worktree command.
2. **Question guard:** If no repo change is requested, answer and run `scripts/wt.sh title clear`
   without creating a worktree.
3. **New task:** Derive lowercase kebab-case `<slug>` (`[a-z0-9._-]`, <= 64 chars) and run
   `scripts/wt.sh create <slug>` (branches `wt/<slug>` `--no-track` from `main`, installs `pre-push`
   hook if absent, binds conversation ID, keeps `WT: ANALYZE:`). Record `worktree`. Never modify `main`.
4. **Follow-up (`continue <slug> <follow-up>`):** Run `scripts/wt.sh status <slug>` to locate
   `worktree`. Skip Step 2 pause ONLY for narrow 1-3 file unambiguous test/typecheck/verify fixes
   (running `title building --slug <slug>` directly).

## 2. Plan & Refine (User Approval Gate)
1. Inspect code, specs, and tests strictly inside `<worktree>` (`../../stratomicon` for read-only
   host checks) while showing `WT: ANALYZE: <Title>`; run
   `python3 -B scripts/impact-scope.py --reverse-deps <path> --json` for shared modules.
2. Draft a concise plan: scope, files, invariants, 2-line **Security & Performance Risk Check**
   (trust boundaries, path/UTF-8 bounds, complexity, resource disposal), TDD plan, and edge cases.
   If the task splits into `2..=6` ordered packages, propose [wt-campaign](../wt-campaign/SKILL.md).
   Run `scripts/wt.sh title draft --slug <slug>` (`WT: DRAFT: <Title>`) before presenting the draft.
3. **Draft revision loop:** On every user request to adjust the draft before approval, immediately
   run `scripts/wt.sh title analyze --slug <slug>` (`WT: ANALYZE: <Title>`), update the draft, and
   run `scripts/wt.sh title draft --slug <slug>` (`WT: DRAFT: <Title>`) again.
4. **Approval & cancel:** Wait for explicit user approval before editing code. On cancel: run
   `scripts/wt.sh discard <slug>` for an empty new worktree, or `scripts/wt.sh title clear`.

## 3. Implement & Run Scoped Verification (TDD)
1. **Mark building:** Immediately on user approval (before sync, edits, or builds), run
   `scripts/wt.sh title building --slug <slug>` (`WT: BUILDING: <Title>`).
2. **Fresh base sync:** If clean with `0` commits ahead and `git -C "<worktree>" rev-list --count HEAD..main` > 0,
   run `git -C "<worktree>" merge --ff-only main` and re-read changed targets.
3. Implement inside `<worktree>` per `AGENTS.md` (Invariants & Gotchas),
   [stratomicon-files-dev-workflow](../stratomicon-files-dev-workflow/SKILL.md),
   [javascript-standards](../javascript-standards/SKILL.md), and
   [update-documentation](../update-documentation/SKILL.md).
4. Never run tests in the same turn as edits; run `tsc --noEmit -p jsconfig.json` (never `npx tsc`).
   Use `./scripts/verify.sh --paths <files...>` in inner loops, then before committing:
   ```bash
   cd "<worktree>" && timeout 180 ./scripts/verify.sh --changed --since main
   ```

## 4. Auto-Commit 1 (Implementation)
Verify branch equals `wt/<slug>`, run `git -C "<worktree>" add -A`, inspect `status --short` /
`diff --cached --stat`, enforce [commit/SKILL.md](../commit/SKILL.md) Section 4 staging guard, and
commit with a factual imperative subject (`P-LANG-RULES`, no version trailer).

## 5. Sharpened Two-Pass Security, Performance & Defect Audit
Audit strictly `git -C "<worktree>" diff main...HEAD` (never re-read unchanged files):
1. **Pass 5a (Diff Scan + Security):** Run
   `cd "<worktree>" && timeout 60 python3 -B scripts/check-rules.py --audit-diff main...HEAD --json`
   (`python -B` on Windows), inspect cues, and check hunks against
   [security-checklist.md](../javascript-standards/references/security-checklist.md) and `AGENTS.md`
   Gotchas (permissions, fail-closed `permission_denied`, path/BiDi/symlink guards, XSS/proto/ReDoS,
   data-only `surfaceContext`, `.nomp` bounds, secrets, cross-OS parity).
2. **Pass 5b (Performance & Disposal):** Check hunks against
   [performance-and-testing.md](../javascript-standards/references/performance-and-testing.md)
   (`O(n * m)` scans, allocs, DOM batching, virtualization, `O(delta)` selection, disposal,
   post-`await` abort/epoch/vault-switch races, missing `M-*` tests). Reject speculative rewrites.
3. **Remediate & Confirm (max `2` rounds, `P-CONVERGENCE`):** Apply minimal fixes + TDD tests ->
   re-run `cd "<worktree>" && timeout 180 ./scripts/verify.sh --changed --since main` (separate turn)
   -> on non-trivial fixes run `check-rules.py --audit-diff HEAD~1..HEAD --json` + hunk check.

## 6. Auto-Commit 2 (Conditional)
Skip if Step 5 changed nothing; else verify `wt/<slug>`, enforce [commit/SKILL.md](../commit/SKILL.md)
Section 4 staging guard, and commit `"Fix and optimize <topic>"`.

## 7. Summary & Handoff
- **Handoff:** Confirm clean `status --short`, run `scripts/wt.sh title review --slug <slug>`
  (`WT: REVIEW: <Title>`), and report: branch/worktree/base, commits (`main..HEAD`), diff stat
  (`main...HEAD`), Step 5 fixes (or `none`), verification summary, comment-only bump note (if any),
  and next commands (`/wt-merge this [push]`, `/wt-merge <slug> [push]`, `/wt-merge all [push]`,
  `/wt-task continue <slug> ...`, `/wt-merge discard <slug|this>`).
- **Review iteration loop:** When the user requests changes during `REVIEW`, immediately run
  `scripts/wt.sh title building --slug <slug>` (`WT: BUILDING: <Title>`), execute Steps 3-6, and
  return to `scripts/wt.sh title review --slug <slug>` (`WT: REVIEW: <Title>`) proposing merge again
  (or loop `analyze` -> `draft` -> `building` -> `review` when a new plan approval is required; keep
  `WT: REVIEW:` for read-only questions).
