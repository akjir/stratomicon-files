---
name: wt-merge
description: Lists, automatically rebases on conflict, squash-merges, fully verifies, commits, and cleans up local wt/<slug> worktrees into main (rolling back main cleanly to HEAD on failure), or discards them safely. Triggered by /wt-merge [list | <slug> [push] | discard <slug>].
---

# Worktree Merge and Cleanup Workflow (`/wt-merge`)

Trigger: `/wt-merge [list | <slug> [push] | discard <slug>]`.

Invoking `/wt-merge <slug>` is the explicit instruction to squash-merge local branch `wt/<slug>` into `main` (automatically rebasing `wt/<slug>` onto `main` inside its worktree if conflicts occur), run full `./scripts/verify.sh` on `main`, commit cleanly on `main` (pushing `main` only when `push` is specified), and delete the temporary worktree and local `wt/<slug>` branch.
- Never push any `wt/<slug>` branch to any remote.
- Never touch or delete branches outside the `wt/` prefix (enforced by `scripts/wt.sh`).
- Keep `plugin.nom` and `rulesets/config.nom` pinned at `0.1.0` unless the user explicitly instructed a version bump (`AGENTS.md` Sec 1).
- Keep the primary `main` checkout clean between merges; never leave ad-hoc uncommitted edits (such as `/learn` skill or doc tweaks) on `main` while `wt/*` worktrees are active (when applying `/learn` updates while `wt/*` worktrees exist, check `scripts/wt.sh list` and confirm whether to commit them directly on `main` or place them inside the active `wt/<slug>` worktree).
- On verification failure or staging-guard failure, restore `main` cleanly back to HEAD via `scripts/wt.sh rollback-main` and keep `wt/<slug>` and its worktree intact for fixes (do not clear the `WT:` / `WT: MERGE:` conversation title while the worktree remains open).
- **Conversation title cleanup:** `scripts/wt.sh cleanup <slug>` (Mode 3 Step 5) and `scripts/wt.sh discard <slug>` (Mode 2) automatically strip any leading `WT:` or `WT: MERGE:` prefix from the current conversation and any recorded originating `/wt-task` conversation (leaving unrelated conversation titles unchanged; silent no-op outside Antigravity). If a merge or discard concludes without invoking `cleanup` or `discard` (for example, the branch was already removed), run `scripts/wt.sh title clear` so any remaining `WT:` or `WT: MERGE:` prefix on the current conversation is removed.

## Mode 1: `list` (or No Arguments)
1. Run `scripts/wt.sh list`.
2. If `list` was requested, or 0 or more than 1 `wt/*` worktree exists, print the output and stop without mutating anything.
3. If no arguments were passed and exactly 1 `wt/*` worktree exists, run `scripts/wt.sh status <slug>`, present the summary, and ask the user to confirm merging `<slug>` before mutating `main`.

## Mode 2: `discard <slug>`
1. Inspect `scripts/wt.sh status <slug>` (when the branch exists) so the removed work is visible in the report.
2. Run `scripts/wt.sh discard <slug>` (this also strips any leading `WT:` or `WT: MERGE:` prefix from the current and originating conversation titles once the branch is removed).
3. If the worktree has uncommitted files, `scripts/wt.sh` exits non-zero and lists them; ask the user for explicit confirmation before running `scripts/wt.sh discard <slug> --force`. Never touch `main`.

## Mode 3: `<slug> [push]` (Squash-Merge into `main`, Verify, Commit, Cleanup)
1. **Remote Check (only if `push`):** Verify `git remote get-url origin` succeeds; abort before mutating anything if `origin` is missing.
2. **Pre-Flight and Squash-Merge:**
   - Run `scripts/wt.sh merge-squash <slug>`. This enforces: primary repo is on `main` and completely clean, `wt/<slug>` exists with no upstream tracking branch, the worktree is clean, and at least 1 commit is ahead of `main`; then executes `git merge --squash wt/<slug>`.
   - **If conflicts occur (automatic worktree rebase and resolution):** `scripts/wt.sh merge-squash` restores `main` cleanly (`git reset --merge` and `git clean -fd`) and lists the conflicting files while keeping `wt/<slug>` intact in `<worktree>`. Capture `orig_base` (`base_commit` from `scripts/wt.sh status <slug>`) first, then resolve conflicts inside `<worktree>` before retrying the squash-merge:
     1. Run `timeout 60 env GIT_EDITOR=true git -C "<worktree>" rebase main`.
     2. On each rebase conflict stop, inspect unmerged paths via `git -C "<worktree>" diff --name-only --diff-filter=U` and review both `main` and `wt/<slug>` changes.
     3. Edit each conflicted file in `<worktree>` to preserve both `main` and `wt/<slug>` behavior, documentation, and tests cleanly, verify zero conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) remain, stage resolved files with `git -C "<worktree>" add <paths>`, and continue via `timeout 60 env GIT_EDITOR=true git -C "<worktree>" rebase --continue` (or `git -C "<worktree>" rebase --skip` if a rebased commit becomes empty). Repeat until the rebase completes.
     4. **Ambiguity safety guard:** If a conflict involves genuinely incompatible architectural, contract, or behavioral choices that cannot be resolved unambiguously without user input (or if rebase fails unexpectedly), run `git -C "<worktree>" rebase --abort`, leave `main` clean and `wt/<slug>` intact, and stop to report the conflicting options to the user.
     5. **Post-rebase semantic drift check and verification inside `<worktree>` (before touching `main`):**
        - When `wt/<slug>` removes or renames exports, config fields, options, or runtime `ui/*` files, grep newly landed files in `<orig_base>..main` inside `<worktree>` for those removed/renamed identifiers so non-conflicting semantic drift (such as newly added callers, tests, `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs`, or `docs/codebase-map.md` file counts) is fixed in `<worktree>` before verification.
        - Once `<worktree>` is clean after rebase (`git -C "<worktree>" status --short` is empty), run full verification inside `<worktree>` (including `check-rules.py`, `.nomp` packaging, Node tests, Python script tests, and direct `tsc --noEmit -p jsconfig.json` when available; never `npx tsc`):
        ```bash
        cd "<worktree>" && timeout 180 ./scripts/verify.sh
        ```
     6. **Bounded rebase-fallout repair (max 2 passes, strictly inside `<worktree>`):** If Step 2.5 fails due to unambiguous rebase-integration fallout (missing import, merged JSDoc type mismatch, stale `EXPECTED_RUNTIME_FILES` list, missing callback forwarding in a newly landed file), fix it minimally inside `<worktree>`, commit the fix on `wt/<slug>` (preserving the Step 4 staging guard), and re-run Step 2.5. If it still fails after 2 passes or requires design choices, stop without mutating `main` and report the failure with `wt/<slug>` intact.
     7. Once Step 2.5 passes with clean `<worktree>`, re-run `scripts/wt.sh merge-squash <slug>` on `main` and proceed directly to Step 3 (if `wt/<slug>` is now 0 commits ahead of `main` because `main` already includes all changes, stop without mutating `main` and ask whether to run `/wt-merge discard <slug>`).
   - **If the squashed diff is empty (`git diff --cached --quiet`):** Stop without creating an empty commit on `main`; inform the user and ask whether to run `/wt-merge discard <slug>`.
3. **Full Verification on `main`:**
   - Never invoke `./scripts/verify.sh` in the same parallel tool turn as file edits.
   - Run the complete verification gate in the primary `main` checkout with OS `timeout` and `NotificationTimeoutSeconds`:
     ```bash
     timeout 180 ./scripts/verify.sh
     ```
   - **On non-zero exit (mandatory clean rollback):** Do **not** commit and do **not** remove the worktree or `wt/<slug>`. Immediately run `scripts/wt.sh rollback-main` to restore `main` cleanly to HEAD (preserving gitignored `build/` and `dist/`). Report the exact verification failure and tell the user `wt/<slug>` remains intact in `../stratomicon-files-wt/<slug>` for fixes (`/wt-task continue <slug> ...`).
4. **Stage and Commit on `main`:**
   - Run `git add -A`, then inspect `git status --short` and `git diff --cached --stat`.
   - Enforce the exact artifact/secret staging guard from `.agents/skills/commit/SKILL.md` Step 3 (`build/`, `dist/`, `target/`, `wasm/target/`, `__pycache__/`, `*.py[cod]`, `Cargo.lock`, `*.nomp`, `*.keystore`, `*.jks`, `.stratomicon/`, `*.sqlite3`, vault or global `config.nom` outside `rulesets/`, `.env`, private keys, credentials). If violated, immediately run `scripts/wt.sh rollback-main`, keep `wt/<slug>` intact, and report the offending paths.
   - Choose a concise factual imperative English subject (`P-LANG-RULES`).
   - Run `git commit -m "<subject>"`.
5. **Cleanup Temp Worktree and Local Branch (Only After Commit Succeeds):**
   - Run `scripts/wt.sh cleanup <slug>`. This verifies `main` is clean, removes `../stratomicon-files-wt/<slug>`, prunes worktrees, deletes local branch `wt/<slug>`, and strips any leading `WT:` or `WT: MERGE:` prefix from the current and originating conversation titles.
6. **Push (Only if `push`):**
   - Run `git push origin main` (never push `wt/<slug>`).
7. **Report:**
   - Report `git log -n 1 --oneline`, resolved rebase conflicts (if any), cleanup confirmation, `git status -sb`, and `scripts/wt.sh list`.
