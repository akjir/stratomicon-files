---
name: wt-merge
description: Lists, automatically rebases on conflict, squash-merges (single or autonomous sequential batch via all), version-bumps, runs automated impact-scoped merge verification (or full pre-push verification when push is requested), auto-repairs non-fundamental failures in the worktree, commits, and cleans up local wt/<slug> worktrees into main (rolling back main cleanly to HEAD on failure), or discards them safely. Triggered by /wt-merge [list | all [push] | <slug> [push] | discard <slug>].
---

# Worktree Merge and Cleanup Workflow (`/wt-merge`)

Trigger: `/wt-merge [list | all [push] | <slug> [push] | discard <slug>]`.

Invoking `/wt-merge <slug>` is the explicit instruction to squash-merge local branch `wt/<slug>` into `main` (automatically rebasing `wt/<slug>` onto `main` inside its worktree if conflicts occur), apply commit-time architectural minor version bumps when production files changed, run automated impact-scoped verification (`scripts/verify.sh --changed --mode merge`) for local merges or full workspace verification (`scripts/verify.sh --push`) when `push` is specified, commit cleanly on `main` (pushing `main` only when `push` is specified), and delete the temporary worktree and local `wt/<slug>` branch. Invoking `/wt-merge all [push]` autonomously discovers strictly `WT: MERGE: <Title>` merge-ready `wt/*` worktrees via `scripts/wt.sh ready-list` (excluding `WTC: MERGE:` campaigns, active `WT:`/`WTC:` tasks, `WT(C): MERGE: RUN:` merges, running, dirty, or unbound worktrees) and executes that full flow sequentially 1-by-1 without follow-up questions while keeping both the batch runner and each originating conversation title synchronized.
- Never push any `wt/<slug>` branch to any remote.
- Never touch or delete branches outside the `wt/` prefix (enforced by `scripts/wt.sh`).
- Keep `rulesets/config.nom` independent schema version (`0.1.0`) untouched unless the schema itself changed (`AGENTS.md` Sec 1).
- Keep the primary `main` checkout clean between merges; never leave ad-hoc uncommitted edits (such as `/learn` skill or doc tweaks) on `main` while `wt/*` worktrees are active (when applying `/learn` updates while `wt/*` worktrees exist, check `scripts/wt.sh list` and confirm whether to commit them directly on `main` or place them inside the active `wt/<slug>` worktree).
- On verification failure or staging-guard failure, immediately restore `main` cleanly back to HEAD via `scripts/wt.sh rollback-main` (never edit production code directly on `main`). For non-fundamental verification failures, repair and commit inside `<worktree>` (`wt/<slug>`) and continue the merge automatically (max `2` passes); stop and ask the user (or record the blocker and continue in Mode 4 `all`) only for fundamental architectural, contract, security, dependency, or UX changes (running `scripts/wt.sh title ready --slug <slug>`, adding `--origin-only` in Mode 4, to restore `WT: MERGE: <Title>` from `WT: MERGE: RUN: <Title>`, or `WTC: MERGE: <Title>` on campaign conversations; never clear to base `<Title>` while the worktree remains open).
- **Conversation title lifecycle:** At the start of Mode 3 (`<slug> [push]`), run `scripts/wt.sh title merging --slug <slug>` to set `WT: MERGE: RUN: <Title>` (preserving `WTC: MERGE: RUN: <Title>` on campaign conversations, on both the current conversation and any recorded originating `/wt-task` conversation; silent no-op outside Antigravity). On any Mode 3 early abort or `rollback-main` where `wt/<slug>` stays open, restore `WT: MERGE: <Title>` (or `WTC: MERGE: <Title>`) via `scripts/wt.sh title ready --slug <slug>`. When `scripts/wt.sh cleanup <slug>` (Mode 3 Step 6) or `scripts/wt.sh discard <slug>` (Mode 2) succeeds, it automatically strips any leading `WT:`, `WT: MERGE:`, `WT: MERGE: RUN:`, `WTC:`, `WTC: MERGE:`, or `WTC: MERGE: RUN:` prefix back to `<Title>` (leaving unrelated titles unchanged). In Mode 4 (`all [push]`), the batch runner manages its own `WT: MERGE: RUN:` title across the entire run and passes `--origin-only` on per-item `title` and `cleanup` calls so each originating conversation transitions `WT(C): MERGE:` -> `WT(C): MERGE: RUN:` -> `<Title>` (or back to `WT(C): MERGE:` on blocker) independently without prematurely clearing the runner or binding the runner ID to branch config. If a merge or discard concludes without invoking `cleanup` or `discard` (for example, the branch was already removed), run `scripts/wt.sh title clear`.

## Mode 1: `list` (or No Arguments)
1. Run `scripts/wt.sh list`.
2. If `list` was requested, or 0 or more than 1 `wt/*` worktree exists, print the output and stop without mutating anything.
3. If no arguments were passed and exactly 1 `wt/*` worktree exists, run `scripts/wt.sh status <slug>`, present the summary, and ask the user to confirm merging `<slug>` before mutating `main`.

## Mode 2: `discard <slug>`
1. Inspect `scripts/wt.sh status <slug>` (when the branch exists) so the removed work is visible in the report.
2. Run `scripts/wt.sh discard <slug>` (this also strips any leading `WT:`, `WT: MERGE:`, or `WT: MERGE: RUN:` prefix from the current and originating conversation titles once the branch is removed).
3. If the worktree has uncommitted files, `scripts/wt.sh` exits non-zero and lists them; ask the user for explicit confirmation before running `scripts/wt.sh discard <slug> --force`. Never touch `main`.

## Mode 3: `<slug> [push]` (Squash-Merge into `main`, Version-Bump, Verify, Commit, Cleanup)
1. **Mark Merge Running and Remote Check:**
   - Run `scripts/wt.sh title merging --slug <slug>` immediately when starting Mode 3 so the conversation title updates to `WT: MERGE: RUN: <Title>`.
   - **Only if `push`:** Verify `git remote get-url origin` succeeds; if `origin` is missing, restore `WT: MERGE: <Title>` via `scripts/wt.sh title ready --slug <slug>` and abort before mutating anything.
2. **Pre-Flight and Squash-Merge:**
   - Run `scripts/wt.sh merge-squash <slug>`. This enforces: primary repo is on `main` and completely clean, `wt/<slug>` exists with no upstream tracking branch, the worktree is clean, and at least 1 commit is ahead of `main`; then executes `git merge --squash wt/<slug>`.
   - **If conflicts occur (automatic worktree rebase and resolution):** `scripts/wt.sh merge-squash` restores `main` cleanly (`git reset --merge` and `git clean -fd`) and lists the conflicting files while keeping `wt/<slug>` intact in `<worktree>`. Capture `orig_base` (`base_commit` from `scripts/wt.sh status <slug>`) first, then resolve conflicts inside `<worktree>` before retrying the squash-merge:
     1. Run `timeout 60 env GIT_EDITOR=true git -C "<worktree>" rebase main`.
     2. On each rebase conflict stop, inspect unmerged paths via `git -C "<worktree>" diff --name-only --diff-filter=U` and review both `main` and `wt/<slug>` changes.
     3. Edit each conflicted file in `<worktree>` to preserve both `main` and `wt/<slug>` behavior, documentation, and tests cleanly, verify zero conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) remain, stage resolved files with `git -C "<worktree>" add <paths>`, and continue via `timeout 60 env GIT_EDITOR=true git -C "<worktree>" rebase --continue` (or `git -C "<worktree>" rebase --skip` if a rebased commit becomes empty). Repeat until the rebase completes.
     4. **Ambiguity safety guard:** If a conflict involves genuinely incompatible architectural, contract, or behavioral choices that cannot be resolved unambiguously without user input (or if rebase fails unexpectedly), run `git -C "<worktree>" rebase --abort`, run `scripts/wt.sh title ready --slug <slug>`, leave `main` clean and `wt/<slug>` intact, and stop to report the conflicting options to the user.
     5. **Post-rebase semantic drift check and automated verification inside `<worktree>` (before touching `main`):**
        - Check non-conflicting semantic drift in both directions before verification using three-dot `git -C "<worktree>" diff main...HEAD` (never two-dot `main..HEAD`, which leaks reverse diffs if `main` advances concurrently):
          - **`wt/<slug>` -> `main`:** When `wt/<slug>` removes or renames exports, config fields, options, or runtime `ui/*` files, grep newly landed files in `<orig_base>..main` inside `<worktree>` for those removed/renamed identifiers so non-conflicting semantic drift (such as newly added callers, tests, `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs`, or `docs/codebase-map.md` file counts) is fixed in `<worktree>` before verification.
          - **`main` -> `wt/<slug>`:** When `<orig_base>..main` migrates or removes APIs, events, manifest keys, or UI conventions (such as settings storage buckets/badges), grep rebased and auto-merged files in `main...HEAD` (including docs, READMEs, and follow-up commits in multi-commit rebases) for stale identifiers or omitted conventions and fix them in `<worktree>`.
        - Once `<worktree>` is clean after rebase (`git -C "<worktree>" status --short` is empty), run automated scoped verification inside `<worktree>`:
        ```bash
        cd "<worktree>" && timeout 180 ./scripts/verify.sh --changed --since main
        ```
     6. **Bounded rebase-fallout repair (max 2 passes, strictly inside `<worktree>`):** If Step 2.5 fails due to unambiguous rebase-integration fallout (missing import, merged JSDoc type mismatch, stale `EXPECTED_RUNTIME_FILES` list, missing callback forwarding in a newly landed file), fix it minimally inside `<worktree>`, commit the fix on `wt/<slug>` (preserving the Step 5 staging guard), and re-run Step 2.5. If it still fails after 2 passes or requires design choices, run `scripts/wt.sh title ready --slug <slug>`, stop without mutating `main`, and report the failure with `wt/<slug>` intact.
     7. Once Step 2.5 passes with clean `<worktree>`, re-run `scripts/wt.sh merge-squash <slug>` on `main` and proceed directly to Step 3 (if `wt/<slug>` is now 0 commits ahead of `main` because `main` already includes all changes, run `scripts/wt.sh title ready --slug <slug>`, stop without mutating `main`, and ask whether to run `/wt-merge discard <slug>`).
   - **If the squashed diff is empty (`git diff --cached --quiet`):** Run `scripts/wt.sh title ready --slug <slug>`, stop without creating an empty commit on `main`, inform the user, and ask whether to run `/wt-merge discard <slug>`.
3. **Architectural Minor Version Bump (Commit Time Only):**
   - Inspect the squashed diff on `main` (`git status --porcelain` and `git diff --cached --stat`).
   - Preview `python3 -B scripts/bump-versions.py --staged` (or `python -B` on Windows) first and verify any detected production file edits (`plugin.nom`, `rulesets/`, `ui/`, `assets/`) represent behavioral or contract changes (not comment- or formatting-only edits) and that `plugin.nom` did not already receive an explicit target version bump in `wt/<slug>`.
   - When a minor bump applies, run `python3 -B scripts/bump-versions.py --staged --apply` to bump `plugin.nom` (`0.X.0` -> `0.(X+1).0`) and sync all mirrors (`README.md`, `docs/architecture.md`, `docs/codebase-map.md`, `docs/guides/development.md`, `docs/specs/plugin-contract.md`, `docs/specs/stratomicon-host-api-extensions.md`, `tests/package_parity.test.mjs`) while leaving `rulesets/config.nom` independent schema version (`0.1.0`) and historical `docs/decisions/*.md` untouched.
   - Complete all version-bump edits before running verification (never invoke `./scripts/verify.sh` in the same parallel tool turn as `edit_file` or `bump-versions.py`).
4. **Automated Verification on `main` (Impact-Scoped for Local Merge, Full Gate Before Push):**
   - **Without `push` (fast, deterministic local merge gate):** Run automated impact-scoped verification covering the squashed diff plus Step 3 version-bump edits (ES-module reverse-import tests, `.nomp` pack + `package_parity.test.mjs` on runtime changes, rules/version-mirror parity, `tsc`, and affected script tests; quiet failure-only output by default):
     ```bash
     timeout 180 ./scripts/verify.sh --changed --mode merge
     ```
   - **With `push` (complete pre-push gate):** Run the full verification suite once before pushing to `origin` (reusing `build/.verify-stamp` if the exact tree already passed):
     ```bash
     timeout 300 ./scripts/verify.sh --push
     ```
   - **On non-zero exit (mandatory clean rollback, then bounded auto-repair vs escalation):**
     1. Do **not** commit on `main` and do **not** remove the worktree or `wt/<slug>`. Immediately run `scripts/wt.sh rollback-main` to restore `main` cleanly to HEAD (preserving gitignored `build/` and `dist/`).
     2. **Fundamental-change escalation guard:** If resolving the failure requires a fundamental architectural, contract, security-boundary, dependency, or UX decision (or if `2` bounded auto-repair passes have already failed), run `scripts/wt.sh title ready --slug <slug>` to downgrade `WT: MERGE: RUN:` back to `WT: MERGE:`, stop without mutating `main`, report the exact verification failure and conflicting choices, and leave `wt/<slug>` intact in `../stratomicon-files-wt/<slug>`.
     3. **Non-fundamental auto-repair (max `2` passes, strictly inside `<worktree>`):** If the failure is an unambiguous mechanical or verification issue (for example `check-rules.py` hygiene/workspace/DAG/version-mirror violations, `tsc --noEmit -p jsconfig.json` JSDoc type errors, stale `EXPECTED_RUNTIME_FILES` or `.nomp` parity assertions, unused imports, or minor merge/test fallout):
        - For stale version-bump assertions caused by Step 3 (outside `<worktree>`), grep the unquoted SemVer string (`X\.Y\.Z`, not `"X\.Y\.Z"`) across `docs/`, `ui/`, and `tests/` so every stale mirror is identified in one pass.
        - Apply the minimal fix strictly inside `<worktree>` (`../stratomicon-files-wt/<slug>`), verify the failed gate directly inside `<worktree>`, and commit the fix on `wt/<slug>` (preserving the Step 5 staging guard and never applying premature minor version bumps inside `<worktree>`).
        - Once `<worktree>` is clean, automatically repeat Steps 2 to 4 on `main` and proceed directly to Steps 5 to 8 without requiring the user to invoke `/wt-task continue` or re-run `/wt-merge`.
5. **Stage and Commit on `main`:**
   - Run `git add -A`, then inspect `git status --short` and `git diff --cached --stat`.
   - Enforce the exact artifact/secret staging guard from `.agents/skills/commit/SKILL.md` Step 4 (`build/`, `dist/`, `__pycache__/`, `*.py[cod]`, `*.nomp`, `*.keystore`, `*.jks`, `.stratomicon/`, `*.sqlite3`, `settings.json`, vault or global `config.nom` outside `rulesets/`, `.env`, private keys, credentials). If violated, immediately run `scripts/wt.sh rollback-main` and `scripts/wt.sh title ready --slug <slug>`, keep `wt/<slug>` intact, and report the offending paths.
   - Choose a concise factual imperative English subject (`P-LANG-RULES`). When Step 3 bumped the plugin version (or `wt/<slug>` landed an explicit version bump), include `Versions: stratomicon-files <X.Y.Z>` in the commit body.
   - Run `git commit -m "<subject>"` (with `-m "Versions: stratomicon-files <X.Y.Z>"` when the plugin version changed).
6. **Cleanup Temp Worktree and Local Branch (Only After Commit Succeeds):**
   - Run `scripts/wt.sh cleanup <slug>`. This verifies `main` is clean, removes `../stratomicon-files-wt/<slug>`, prunes worktrees, deletes local branch `wt/<slug>`, and strips any leading `WT:`, `WT: MERGE:`, or `WT: MERGE: RUN:` prefix from the current and originating conversation titles.
7. **Push (Only if `push`):**
   - Run `git push origin main` (never push `wt/<slug>`). If the managed local `pre-push` hook (`scripts/wt.sh install-hooks`) is installed, re-running `scripts/verify.sh --push` inside the hook reuses `build/.verify-stamp` if Step 4 already verified the exact committed tree (or runs the full gate once if commits landed locally before push).
8. **Report:**
   - Report `git log -n 1 --oneline`, resolved rebase conflicts or Step 4 worktree auto-repairs (if any), bumped version (if any), verification mode executed, cleanup confirmation, `git status -sb`, and `scripts/wt.sh list`.

## Mode 4: `all [push]` (Autonomous Sequential Batch Merge)
Read [references/batch-merge.md](references/batch-merge.md) before executing `/wt-merge all` or `/wt-merge all push`. It defines the fail-closed `scripts/wt.sh ready-list --porcelain` queue snapshot, OOM-isolated sequential per-worktree loop (using Mode 3 Steps 2 to 5 with `--origin-only` title sync and cleanup), single post-batch `--push` gate, and runner title finalization.
