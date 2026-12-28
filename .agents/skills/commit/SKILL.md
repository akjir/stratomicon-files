---
name: commit
description: Stages and commits open workspace changes after verification gates (or immediately with force), guarding against build artifacts or secrets, and optionally pushes to origin. Triggered by /commit [force] [push] [<message>].
---

# Commit Workflow

Trigger: `/commit [force] [push] [<message>]`. Invoking `/commit` is the explicit instruction to commit (and push when `push` is set). Never edit, fix, refactor, or create files (including `CHANGELOG.md`) during this workflow.
- `force`: Skip Step 2 verification.
- `push`: Push to `origin` (Step 4), including pushing existing local commits when the working tree is clean. May combine with `force`.
- `<message>`: Explicit commit subject (overrides auto-generated subject).

1. **Pre-Flight:** Run `git rev-parse --is-inside-work-tree`; abort if not a Git repo. When `push` is set, verify `git remote get-url origin` succeeds; abort if `origin` is missing. Run `git status --porcelain`. If empty: stop cleanly when `push` is not set; when `push` is set, skip Steps 2-3 and proceed directly to Step 4.
2. **Verify (skip if `force`):** Run `./scripts/verify.sh` (with `NotificationTimeoutSeconds`). On non-zero exit, abort immediately without staging, committing, or pushing; report the exact failure.
3. **Stage & Commit:** Run `git add -A`, then inspect `git status --short` and `git diff --cached --stat`. Abort immediately without committing or pushing if any disposable build/package artifacts (`build/`, `dist/`, `target/`, `wasm/target/`, `__pycache__/`, `*.py[cod]`, `Cargo.lock`, `*.nomp`, `*.keystore`, `*.jks`) or local/secret files (`.stratomicon/`, `*.sqlite3`, vault or global `config.nom` outside `rulesets/`, `.env`, private keys, credentials) are staged. Choose subject per `P-LANG-RULES` (`<message>` or concise factual imperative English, zero emojis or filler). Run `git commit -m "<subject>"`; report `git log -n 1 --oneline` and `git status --short`.
4. **Push (only if `push`):** Run `git push origin HEAD`; report the push result and `git status -sb`.
