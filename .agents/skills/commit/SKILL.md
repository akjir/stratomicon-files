---
name: commit
description: >-
  Commit-time minor version bumps, impact verification, artifact/secret staging guards, commit,
  and optional push. Trigger: /commit [force] [push] [<message>].
---

# Commit Workflow (`/commit`)

Trigger: `/commit [force] [push] [<message>]`. Authorizes committing (and pushing if `push` is set).
Never fix code, refactor, or edit `CHANGELOG.md` here; only Step 2 version bumping is permitted.
- `force`: Skip Step 3 verification.
- `push`: Push to `origin` (Step 5), including existing local commits on a clean tree.
- `<message>`: Explicit subject overriding the auto-generated subject.

## 1. Pre-Flight
Verify `git rev-parse --is-inside-work-tree`; if `push`, verify `git remote get-url origin`.
Check `git status --porcelain`: if empty, stop cleanly without `push`, or jump to Step 5 if `push`.

## 2. Architectural Minor Version Bump (Commit Time Only)
Check `git status --porcelain` and `git diff --stat`. Only functional edits to `plugin.nom`,
`rulesets/`, `ui/`, or `assets/` bump (`0.X.0` -> `0.(X+1).0`). Pure doc, comment, formatting,
script, type, or test edits do not bump. Skip if an explicit target bump is already present.
- Preview: `python3 -B scripts/bump-versions.py` (`python -B` on Windows when `python3` hits the
  `WindowsApps` stub; refresh `$env:PATH` from User+Machine registry if newly installed).
- Apply: `python3 -B scripts/bump-versions.py --apply` (`scripts/_common.py` `VERSION_MIRRORS`
  syncs all mirrors; `rulesets/config.nom` `0.1.0` and `docs/decisions/*.md` stay untouched).
- Verify parity: `python3 -B scripts/bump-versions.py --check --json`.
- Finish all Step 2 edits before Step 3 (separate tool turn).

## 3. Verify (Skip if `force`)
- **Local commit:** `./scripts/verify.sh --changed --mode merge` (with `NotificationTimeoutSeconds`).
- **With `push`:** `./scripts/verify.sh --push` (reuses `build/.verify-stamp` on matching tree hash;
  on Windows CPU contention use `--serial` + `STRATOMICON_RULES_TIMEOUT_SECS=180`, not `force`).
- On failure: abort without staging, committing, or pushing; report exact failure.

## 4. Stage & Commit (Canonical Staging Guard)
Run `git add -A`, inspect `git status --short` and `git diff --cached --stat`. Abort if any blocked
path is staged:

| Category | Blocked Paths |
| :--- | :--- |
| Build / package | `build/`, `dist/`, `__pycache__/`, `*.py[cod]`, `*.nomp`, `*.keystore`, `*.jks` |
| Local / secrets | `.stratomicon/`, `*.sqlite3`, `settings.json`, non-`rulesets/` `config.nom`, `.env`, keys |

Use a factual imperative subject (`P-LANG-RULES`). If Step 2 bumped the version, pass
`-m "<subject>" -m "Versions: stratomicon-files <X.Y.Z>"`. Report `git log -n 1 --oneline` and
`git status --short`.

## 5. Push (Only if `push`)
If Step 1 saw a clean tree and not `force`, run `./scripts/verify.sh --push` first. Then run
`git push origin HEAD` and report output + `git status -sb`.
