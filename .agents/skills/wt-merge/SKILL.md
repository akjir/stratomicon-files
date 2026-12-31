---
name: wt-merge
description: >-
  Lists, resolves current-conversation worktrees via this, rebases, squash-merges (single or batch
  via all), bumps, verifies, commits, and cleans up local wt/<slug> worktrees. Trigger:
  /wt-merge [list|all [push]|this [push]|<slug> [push]|discard <slug|this>].
---

# Worktree Merge and Cleanup Workflow (`/wt-merge`)

Trigger: `/wt-merge [list | all [push] | this [push] | <slug> [push] | discard <slug|this>]`.

`/wt-merge <slug|this>` authorizes squash-merging local `wt/<slug>` into `main` (auto-rebasing on
conflicts), commit-time minor version bumping for production changes, running impact-scoped merge
verification (`--changed --mode merge`) or full pre-push verification (`--push`), committing on
`main` (pushing only if `push`), and removing the worktree and branch. `/wt-merge all [push]` merges
all `WT: REVIEW:` ready worktrees 1-by-1 via [references/batch-merge.md](references/batch-merge.md).

## Guardrails, `this` Resolution, and Title Lifecycle
- Never push `wt/<slug>` or touch non-`wt/` branches (`scripts/wt.sh`). Keep `rulesets/config.nom`
  schema `0.1.0` untouched unless schema changed (`AGENTS.md`).
- **Review-only merge gate:** Only worktrees in `REVIEW` state may be merged in both Mode 3
  (`WT: REVIEW:` or `WTC: REVIEW:` via `scripts/wt.sh preflight-merge <slug> --require-review`) and
  Mode 4 (`all`, strictly `WT: REVIEW:` via `scripts/wt.sh ready-list`). Reject `ANALYZE`, `DRAFT`,
  `BUILDING`, `MERGING`, unmarked, unbound, or active-turn worktrees without mutating `main` or titles.
- Keep primary `main` clean between merges; never leave ad-hoc `/learn` edits on `main` while `wt/*`
  worktrees exist (check `scripts/wt.sh list` and confirm placement).
- On verification or staging-guard failure, immediately run `scripts/wt.sh rollback-main` (never edit
  prod code on `main`). Repair unambiguous mechanical issues inside `<worktree>` (max `2` passes);
  escalate fundamental design, contract, security, dependency, or UX choices while restoring `review`.
- **Unambiguous `this` resolution:** For `this [push]` or `discard this`, run
  `scripts/wt.sh resolve-this` BEFORE mutating `main` or titles:
  - Exactly `1` bound active `wt/<slug>` (and no contradicting slug focus in this conversation): use
    that `<slug>`.
  - `> 1` bound active `wt/*` worktrees: fail closed immediately without mutating `main` or titles,
    list the conflicting slugs, and ask for `/wt-merge <slug>`.
  - `0` bound active worktrees (or outside Antigravity without `ANTIGRAVITY_CONVERSATION_ID`): fall
    back ONLY when this conversation unambiguously identifies strictly `1` active `wt/<slug>` present
    in `scripts/wt.sh list`; otherwise fail closed, show `scripts/wt.sh list`, and ask for
    `/wt-merge <slug>`.

| Lifecycle Event | Command | Title Prefix Result |
| :--- | :--- | :--- |
| Mode 3 starts | `scripts/wt.sh title merging --slug <slug>` | `WT(C): MERGING: <Title>` |
| Mode 3 abort / rollback (open) | `scripts/wt.sh title review --slug <slug>` | `WT(C): REVIEW: <Title>` |
| Mode 3 cleanup / Mode 2 discard | `scripts/wt.sh cleanup\|discard <slug>` | `<Title>` (stripped) |
| Mode 4 (`all`) runner & per-item | `title merging-all --title "<summary>"` + `--origin-only` | `WT: ALL: MERGING: <summary>`; origin `WT: MERGING:` / `WT: REVIEW:` / `<Title>` |
| Branch gone without cleanup | `scripts/wt.sh title clear` | `<Title>` (stripped) |

(Title commands are silent no-ops outside Antigravity.)

## Mode 1: `list` (or No Arguments)
1. Run `scripts/wt.sh list` (or `--json`).
2. If `list` was passed, or `0` or `> 1` worktrees exist, print output and stop.
3. If no args and exactly `1` worktree exists, run `scripts/wt.sh status <slug>` (or `--json`) and
   ask confirmation before mutating `main`.

## Mode 2: `discard <slug|this>`
1. Resolve `this` via `scripts/wt.sh resolve-this` if given (fail-closed if ambiguous).
2. Inspect `scripts/wt.sh status <slug>` (if branch exists) for visibility.
3. Run `scripts/wt.sh discard <slug>`. If dirty, get explicit confirmation before `--force`. Never touch `main`.

## Mode 3: `<slug|this> [push]`
1. **Resolve, Verify `REVIEW` Gate, Mark Merging & Remote Check:** If `this` was passed, resolve
   `<slug>` via `scripts/wt.sh resolve-this` (fail-closed on `0` or `> 1` unambiguous matches). Run
   `scripts/wt.sh preflight-merge <slug> --require-review` BEFORE mutating any title (abort cleanly
   without changing titles if not in `REVIEW`). Run `scripts/wt.sh title merging --slug <slug>`
   (`WT(C): MERGING: <Title>`). If `push`, verify `git remote get-url origin` (restore
   `title review --slug <slug>` and abort if missing).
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
        `git -C "<worktree>" rebase --abort`, `scripts/wt.sh title review --slug <slug>`, and stop.
     4. **Bidirectional post-rebase semantic drift check (`main...HEAD`, never `main..HEAD`):**
        - `wt/<slug>` -> `main`: grep `orig_base..main` for removed/renamed exports, options, or
          runtime files (`EXPECTED_RUNTIME_FILES`, `docs/codebase-map.md`) and fix in `<worktree>`.
        - `main` -> `wt/<slug>`: grep `main...HEAD` (including docs and follow-up commits) for APIs,
          events, manifest keys, CSS tokens, or UI conventions migrated in `orig_base..main`.
     5. Verify clean `<worktree>`: `cd "<worktree>" && timeout 180 ./scripts/verify.sh --changed --since main`.
        Fix unambiguous rebase fallout strictly in `<worktree>` (commit with staging guard, max `2`
        passes); else restore `title review --slug <slug>` and stop.
     6. Re-run `scripts/wt.sh merge-squash <slug>` on `main` (if `0` ahead or empty cached diff,
        restore `title review --slug <slug>` and ask whether to `/wt-merge discard <slug>`).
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
     2. Escalate (`title review --slug <slug>` and stop) on fundamental choices or after `2` failed passes.
     3. **Non-fundamental auto-repair (max `2` passes in `<worktree>`):** Fix unambiguous mechanical
        issues (`check-rules.py`, `tsc`, stale `EXPECTED_RUNTIME_FILES` or mirrors; grep unquoted
        `X\.Y\.Z` across `docs/`, `ui/`, `tests/`), verify in `<worktree>`, commit on `wt/<slug>`
        (staging guard, no premature bump), and retry Steps 2-4.
5. **Stage & Commit on `main`:** Run `git add -A`, check `status --short` / `diff --cached --stat`,
   enforce [commit/SKILL.md](../commit/SKILL.md) Section 4 staging guard (on violation: `rollback-main`
   + `title review --slug <slug>` and abort). Commit with factual imperative subject (`P-LANG-RULES`)
   plus `-m "Versions: stratomicon-files <X.Y.Z>"` when bumped.
6. **Cleanup:** Run `scripts/wt.sh cleanup <slug>`.
7. **Push (Only if `push`):** Run `git push origin main` (`pre-push` hook reuses `build/.verify-stamp`).
8. **Report:** `git log -n 1 --oneline`, conflicts/repairs, bumped version, verify mode, cleanup,
   `git status -sb`, `scripts/wt.sh list`.

## Mode 4: `all [push]`
Read [references/batch-merge.md](references/batch-merge.md) before running `/wt-merge all [push]`.
Uses `scripts/wt.sh ready-list --json` / `--porcelain`, sequential OOM-isolated Mode 3 Steps 2-5
with `--origin-only` sync, single post-batch `--push` gate, and runner title finalization.
