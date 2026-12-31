# Mode 4: `all [push]` (Autonomous Sequential Batch Merge)

Load for `/wt-merge all` or `/wt-merge all push`. Enforces the `REVIEW`-only merge gate:
sequentially merges strictly `WT: REVIEW: <Title>` ready `wt/*` worktrees without questions while
skipping `WTC:*` campaigns, `WT: ANALYZE:`/`DRAFT:`/`BUILDING:`/`MERGING:` tasks, bare/empty titles,
running conversations, and dirty/unbound trees.

## Guardrails
- Never call `ask_question` or pause mid-batch. Resolve unambiguous mechanical conflicts/repairs per
  `AGENTS.md`; on fundamental design, contract, security, dependency, or UX ambiguity, roll back `main`,
  keep `<worktree>`, restore origin `WT: REVIEW:`, record the blocker, and continue.
- Execute strictly `1` worktree at a time.
- On Linux hosts with `systemd-run --user --scope`, wrap `./scripts/verify.sh` calls in
  `systemd-run --user --scope -p MemoryMax=4G --` with OS `timeout` and `NotificationTimeoutSeconds`.

## Procedure
1. **Preflight & Queue Snapshot (Before Mutating Runner Title):**
   - Confirm clean `main` checkout; if `push`, confirm `git remote get-url origin`. Abort cleanly if not.
   - Run `scripts/wt.sh ready-list --json` (or `--porcelain`) BEFORE `title merging-all` so self-owned
     `WT: REVIEW:` branches remain `ready`.
   - Collect `ready` rows oldest-tip-first (`WT: REVIEW: <Title>`, `RUN_STATE_IDLE`; `WTC:*` skipped as
     `conversation_campaign`) and save `skip` reasons. Track `self_owned_slug`, any prior unqueued
     runner state (`analyze`/`draft`/`building`), and the runner's pre-batch base title when it owns
     an open worktree via `git config --get-all "branch.wt/<slug>.antigravityConversationId"`.
   - If `0` ready: show `scripts/wt.sh ready-list` and stop without changing titles.
2. **Start Batch Runner & Checklist:**
   - Summarize queued items concisely (short topics or slugs, e.g. `"Auth fix, UI tokens"` or
     `"3 tasks (auth, ui, docs)"`) and run `scripts/wt.sh title merging-all --title "<short summary>"`
     (`WT: ALL: MERGING: <short summary>`).
   - Publish `update_steps` with one step per queued `<slug>` plus a final gate/report step.
3. **Sequential Loop (`1..N`):** For each queued `<slug>`:
   1. **Live TOCTOU Re-Check:** Confirm clean `main` and re-check via
      `scripts/wt.sh ready-list --slug <slug> --allow-current-merging --json` (or `--porcelain`).
      If not `ready`, log live skip reason, update `update_steps`, and continue.
   2. **Mark Origin Merging:** `scripts/wt.sh title merging --slug <slug> --origin-only` (origin shows
      `WT: MERGING: <Task Title>` while runner keeps `WT: ALL: MERGING: <short summary>` and is never
      recorded on the branch).
   3. **Mode 3 Steps 2-5 ([SKILL.md](../SKILL.md)):**
      - Run `scripts/wt.sh merge-squash <slug>`. On conflict, run Mode 3 Step 2 rebase, `main...HEAD`
        drift check, and OOM-isolated `./scripts/verify.sh --changed --since main` (max `2` passes).
      - Empty diff / `0` commits ahead: do not auto-discard; ensure clean `main`, run
        `scripts/wt.sh title review --slug <slug> --origin-only`, record blocker, and continue.
      - Preview/apply `python3 -B scripts/bump-versions.py --staged [--apply]` in a separate turn.
      - Run OOM-isolated merge gate:
        `systemd-run --user --scope -p MemoryMax=4G -- timeout 180 ./scripts/verify.sh --changed --mode merge`
      - **On failure:** Run `scripts/wt.sh rollback-main`. Repair unambiguous issues in `<worktree>`
        (max `2` passes). On fundamental choices, staging-guard violations, or `2` failures: abort
        rebase, verify `rollback-main`, run `scripts/wt.sh title review --slug <slug> --origin-only`,
        record blocker, update `update_steps`, and continue.
      - On green: enforce [commit/SKILL.md](../../commit/SKILL.md) Section 4 staging guard and commit
        on `main` (`Versions: stratomicon-files <X.Y.Z>` trailer when bumped).
   4. **Cleanup:** Run `scripts/wt.sh cleanup <slug> --origin-only` (strips origin title to
      `<Task Title>` while runner keeps `WT: ALL: MERGING: <short summary>`).
   5. Mark step `done` in `update_steps`.
4. **Single Pre-Push Gate & Push (If `push` and >= 1 Commit Landed):**
   - Run `systemd-run --user --scope -p MemoryMax=4G -- timeout 300 ./scripts/verify.sh --push`.
   - On green, run `git push origin main`. On failure, report without reverting landed commits.
5. **Finalize Runner Title & Report:**
   - Blocked `self_owned_slug` -> `title review --slug <self_owned_slug> --title "<original base title>"`;
     unqueued open worktree owned by runner -> restore prior state (`analyze`/`draft`/`building`) with
     `--title "<original base title>"`; else -> `title clear` (leaves `<short summary>`).
   - Run `scripts/wt.sh ready-list` and `git status -sb`; mark all `update_steps` `done`. Report
     merged, blocked, skipped, newly ready items, and push status.
