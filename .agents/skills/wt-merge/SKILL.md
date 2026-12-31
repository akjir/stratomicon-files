---
name: wt-merge
description: >-
  Lists, rebases, squash-merges (single or batch via all), bumps, verifies, commits, and cleans up
  local wt/<slug> worktrees. Trigger: /wt-merge [list|all [push]|<slug> [push]|discard <slug>].
---

# Worktree Merge and Cleanup Workflow (`/wt-merge`)

Trigger: `/wt-merge [list | all [push] | <slug> [push] | discard <slug>]`.

`/wt-merge <slug>` authorizes squash-merging local `wt/<slug>` into `main` (auto-rebasing on
conflicts), commit-time minor version bumping for production changes, running impact-scoped merge
verification (`--changed --mode merge`) or full pre-push verification (`--push`), committing on
`main` (pushing only if `push`), and removing the worktree and branch. `/wt-merge all [push]` merges
all `WT: MERGE:` ready worktrees 1-by-1 via [references/batch-merge.md](references/batch-merge.md).

## Guardrails & Title Lifecycle
- Never push `wt/<slug>` or touch non-`wt/` branches (`scripts/wt.sh`). Keep `rulesets/config.nom`
  schema `0.1.0` untouched unless schema changed (`AGENTS.md`).
- Keep primary `main` clean between merges; never leave ad-hoc `/learn` edits on `main` while `wt/*`
  worktrees exist (check `scripts/wt.sh list` and confirm placement).
- On verification or staging-guard failure, immediately run `scripts/wt.sh rollback-main` (never edit
  prod code on `main`). Repair unambiguous mechanical issues inside `<worktree>` (max `2` passes);
  escalate fundamental design, contract, security, dependency, or UX choices.

| Lifecycle Event | Command | Title Prefix Result |
| :--- | :--- | :--- |
| Mode 3 starts | `scripts/wt.sh title merging --slug <slug>` | `WT(C): MERGE: RUN: <Title>` |
| Mode 3 abort / rollback (open) | `scripts/wt.sh title ready --slug <slug>` | `WT(C): MERGE: <Title>` |
| Mode 3 cleanup / Mode 2 discard | `scripts/wt.sh cleanup\|discard <slug>` | `<Title>` (stripped) |
| Mode 4 (`all`) per-item sync | Add `--origin-only` to `title` / `cleanup` | Origin only; runner stays running |
| Branch gone without cleanup | `scripts/wt.sh title clear` | `<Title>` (stripped) |

(Title commands are silent no-ops outside Antigravity.)

## Mode 1: `list` (or No Arguments)
1. Run `scripts/wt.sh list` (or `--json`).
2. If `list` was passed, or `0` or `> 1` worktrees exist, print output and stop.
3. If no args and exactly `1` worktree exists, run `scripts/wt.sh status <slug>` (or `--json`) and
   ask confirmation before mutating `main`.

## Mode 2: `discard <slug>`
1. Inspect `scripts/wt.sh status <slug>` (if branch exists) for visibility.
2. Run `scripts/wt.sh discard <slug>`. If dirty, get explicit confirmation before `--force`. Never touch `main`.

## Mode 3: `<slug> [push]`
1. **Mark Running & Remote Check:** Run `scripts/wt.sh title merging --slug <slug>`. If `push`, verify
   `git remote get-url origin` (restore `title ready --slug <slug>` and abort if missing).
2. **Pre-Flight & Squash-Merge:** Run `scripts/wt.sh merge-squash <slug>` (checks clean `main`, clean
   worktree, no upstream, >= 1 commit ahead, then `git merge --squash wt/<slug>`).
   - **On conflicts (auto-rebase in `<worktree>`):** `merge-squash` resets `main` cleanly and lists
     conflicts. Resolve inside `<worktree>`:
     1. Record `orig_base="$(git merge-base main "wt/<slug>")"`; run
        `timeout 60 env GIT_EDITOR=true git -C "<worktree>" rebase main`.
     2. Inspect unmerged files (`git -C "<worktree>" diff --name-only --diff-filter=U`), merge both
        sides cleanly, verify zero conflict markers, `add <paths>`, and `rebase --continue` (`--skip`
        if empty).
     3. **Ambiguity guard:** For incompatible design/contract/UX choices or unexpected errors, run
        `git -C "<worktree>" rebase --abort`, `scripts/wt.sh title ready --slug <slug>`, and stop.
     4. **Bidirectional post-rebase semantic drift check (`main...HEAD`, never `main..HEAD`):**
        - `wt/<slug>` -> `main`: grep `orig_base..main` for removed/renamed exports, options, or
          runtime files (`EXPECTED_RUNTIME_FILES`, `docs/codebase-map.md`) and fix in `<worktree>`.
        - `main` -> `wt/<slug>`: grep `main...HEAD` (including docs and follow-up commits) for APIs,
          events, manifest keys, CSS tokens, or UI conventions migrated in `orig_base..main`.
     5. Verify clean `<worktree>`: `cd "<worktree>" && timeout 180 ./scripts/verify.sh --changed --since main`.
        Fix unambiguous rebase fallout strictly in `<worktree>` (commit with staging guard, max `2`
        passes); else restore `title ready` and stop.
     6. Re-run `scripts/wt.sh merge-squash <slug>` on `main` (if `0` ahead or empty cached diff,
        restore `title ready` and ask whether to `/wt-merge discard <slug>`).
3. **Architectural Minor Version Bump (Commit Time Only):**
   - Inspect `git status --porcelain` and `git diff --cached --stat`.
   - Preview `python3 -B scripts/bump-versions.py --staged` (`python -B` on Windows), confirm
     functional prod changes (`plugin.nom`, `rulesets/`, `ui/`, `assets/`) and no pre-applied bump,
     then run `--staged --apply` (per [commit/SKILL.md](../commit/SKILL.md) Section 2; verify via
     `bump-versions.py --check --json`). Finish edits before Step 4 (separate turn).
4. **Automated Verification on `main`:**
   - Local merge (no `push`): `timeout 180 ./scripts/verify.sh --changed --mode merge`
   - With `push`: `timeout 300 ./scripts/verify.sh --push`
   - **On failure:**
     1. Immediately run `scripts/wt.sh rollback-main`.
     2. Escalate (`title ready --slug <slug>` and stop) on fundamental choices or after `2` failed passes.
     3. **Non-fundamental auto-repair (max `2` passes in `<worktree>`):** Fix unambiguous mechanical
        issues (`check-rules.py`, `tsc`, stale `EXPECTED_RUNTIME_FILES` or mirrors; grep unquoted
        `X\.Y\.Z` across `docs/`, `ui/`, `tests/`), verify in `<worktree>`, commit on `wt/<slug>`
        (staging guard, no premature bump), and retry Steps 2-4.
5. **Stage & Commit on `main`:** Run `git add -A`, check `status --short` / `diff --cached --stat`,
   enforce [commit/SKILL.md](../commit/SKILL.md) Section 4 staging guard (on violation: `rollback-main`
   + `title ready` and abort). Commit with factual imperative subject (`P-LANG-RULES`) plus
   `-m "Versions: stratomicon-files <X.Y.Z>"` when bumped.
6. **Cleanup:** Run `scripts/wt.sh cleanup <slug>`.
7. **Push (Only if `push`):** Run `git push origin main` (`pre-push` hook reuses `build/.verify-stamp`).
8. **Report:** `git log -n 1 --oneline`, conflicts/repairs, bumped version, verify mode, cleanup,
   `git status -sb`, `scripts/wt.sh list`.

## Mode 4: `all [push]`
Read [references/batch-merge.md](references/batch-merge.md) before running `/wt-merge all [push]`.
Uses `scripts/wt.sh ready-list --json` / `--porcelain`, sequential OOM-isolated Mode 3 Steps 2-5
with `--origin-only` sync, single post-batch `--push` gate, and runner title finalization.
