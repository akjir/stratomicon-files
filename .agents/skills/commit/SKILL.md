---
name: commit
description: Applies commit-time architectural minor version bumps for production changes, verifies, stages, and commits open workspace changes (guarding against build artifacts or secrets), and optionally pushes to origin. Triggered by /commit [force] [push] [<message>].
---

# Commit Workflow

Trigger: `/commit [force] [push] [<message>]`. Invoking `/commit` is the explicit instruction to commit (and push when `push` is set). Never fix code, refactor logic, or edit `CHANGELOG.md` during this workflow; the sole permitted pre-commit edit is the Step 2 architectural minor version bump and its required version-mirror sync.
- `force`: Skip Step 3 verification.
- `push`: Push to `origin` (Step 5), including pushing existing local commits when the working tree is clean. May combine with `force`.
- `<message>`: Explicit commit subject (overrides auto-generated subject).

1. **Pre-Flight:** Run `git rev-parse --is-inside-work-tree`; abort if not a Git repo. When `push` is set, verify `git remote get-url origin` succeeds; abort if `origin` is missing. Run `git status --porcelain`. If empty: stop cleanly when `push` is not set; when `push` is set, skip Steps 2-4 and proceed directly to Step 5.
2. **Architectural Minor Version Bump (Commit Time Only):** Inspect the open diff (`git status --porcelain` and `git diff --stat`) to determine whether production runtime files (`plugin.nom`, `rulesets/`, `ui/`, `assets/`) changed functionally. Pure documentation, comment, formatting, script, type, or test-only edits do not bump versions. Skip bumping if an explicit target version bump was already applied in the working tree.
   - Preview via `python3 -B scripts/bump-versions.py` (or `python -B scripts/bump-versions.py` on Windows hosts where `python3` hits the `WindowsApps` stub, refreshing `$env:PATH` from User+Machine registry if Python was recently installed), then apply via `python3 -B scripts/bump-versions.py --apply` when production changes warrant a minor bump (`0.X.0` -> `0.(X+1).0`).
   - `scripts/bump-versions.py` updates depth-1 `version` in `plugin.nom` and syncs all version mirrors (`README.md`, `docs/architecture.md`, `docs/codebase-map.md`, `docs/guides/development.md`, `docs/specs/plugin-contract.md`, `docs/specs/stratomicon-host-api-extensions.md`, `tests/package_parity.test.mjs`) while keeping `rulesets/config.nom` independent schema version (`0.1.0`) and historical `docs/decisions/*.md` untouched.
   - Complete all Step 2 edits before running Step 3 verification.
3. **Verify (skip if `force`):**
   - **Without `push` (local commit):** Run `./scripts/verify.sh --changed --mode merge` (with `NotificationTimeoutSeconds`) so `scripts/impact-scope.py` deterministically verifies the exact impacted JS ES-module reverse-import cluster, rules/hygiene, `.nomp` packaging (when runtime files changed), `tsc`, and affected script tests.
   - **With `push` (pre-push full gate):** Run `./scripts/verify.sh --push` (with `NotificationTimeoutSeconds`; on Windows hosts hitting CPU contention timeouts, pass `--serial` with `STRATOMICON_RULES_TIMEOUT_SECS=180` instead of bypassing verification with `force`). When `build/.verify-stamp` matches the exact current workspace tree hash, it skips redundant re-execution; otherwise it runs the full verification gate.
   - On non-zero exit, abort immediately without staging, committing, or pushing; report the exact failure.
4. **Stage & Commit:** Run `git add -A`, then inspect `git status --short` and `git diff --cached --stat`. Abort immediately without committing or pushing if any disposable build/package artifacts (`build/`, `dist/`, `__pycache__/`, `*.py[cod]`, `*.nomp`, `*.keystore`, `*.jks`) or local/secret files (`.stratomicon/`, `*.sqlite3`, `settings.json`, vault or global `config.nom` outside `rulesets/`, `.env`, private keys, credentials) are staged. Choose subject per `P-LANG-RULES` (`<message>` or concise factual imperative English, zero emojis or filler). When Step 2 bumped the plugin version, include `Versions: stratomicon-files <X.Y.Z>` in the commit body (`git commit -m "<subject>" -m "Versions: stratomicon-files <X.Y.Z>"`); otherwise run `git commit -m "<subject>"`. Report `git log -n 1 --oneline` and `git status --short`.
5. **Push (only if `push`):** If Step 1 saw a clean working tree (skipping Steps 2-4) and `force` is not set, run `./scripts/verify.sh --push` before pushing so unpushed local commits pass the full gate once. Then run `git push origin HEAD`; report the push result and `git status -sb`.
