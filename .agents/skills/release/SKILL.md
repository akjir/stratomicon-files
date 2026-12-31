---
name: release
description: >-
  Release workflow: Git/gh pre-flight, full verify, version sync, .nomp pack, optional changelog,
  tag, push, and GitHub Release. Trigger: /release [v]<X.Y.Z>.
---

# Stratomicon Files Release Workflow (`/release`)

Trigger: `/release <X.Y.Z>` or `/release v<X.Y.Z>`. Authorizes release commit, annotated tag, push,
and GitHub Release once all gates pass. Never bypass verification gates.

## 1. Pre-Flight
1. **Normalize Version:** Strip leading `v` -> `<VERSION>` (`^\d+\.\d+\.\d+$`; tags omit `v`, e.g.
   `0.10.0`). Abort and ask for `X.Y.Z` if invalid.
2. **Git State:** Verify inside Git repo, on `main` (or target release branch), and
   `git status --porcelain` is empty.
3. **Remote & `gh`:** Verify `git remote get-url origin`, `gh auth status`, and resolve
   `REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)`.
4. **Collision Check:** Abort if any exist:
   - `git tag -l "<VERSION>" "v<VERSION>"`
   - `git ls-remote --tags origin "refs/tags/<VERSION>" "refs/tags/v<VERSION>"`
   - `gh release view "<VERSION>"` or `gh release view "v<VERSION>"`
5. **Baseline Gate:** Verify docs match repo (`update-documentation`) and run `./scripts/verify.sh --full`.

## 2. Version Alignment
1. Preview `python3 -B scripts/bump-versions.py --set <VERSION>` (`python -B` on Windows), then apply
   `python3 -B scripts/bump-versions.py --set <VERSION> --apply` (updates `plugin.nom` and all
   `VERSION_MIRRORS` in `scripts/_common.py`).
2. Keep `rulesets/config.nom` at `0.1.0` unless the schema itself changed.
3. Confirm zero drift: `python3 -B scripts/bump-versions.py --check --json` and
   `python3 -B scripts/check-rules.py`.

## 3. Changelog (`CHANGELOG.md`, Optional)
Never create `CHANGELOG.md` unless requested. If absent, skip. If present: confirm `## [Unreleased]`
is non-empty (else ask), audit via [changelog-updater](../changelog-updater/SKILL.md), and replace
`## [Unreleased]` with `## [<VERSION>] - <YYYY-MM-DD>` (local date; no empty `[Unreleased]`).

## 4. Post-Bump Verify, Commit, Tag & Push
1. Re-run `./scripts/verify.sh --full` (builds `dist/plugins/stratomicon-files-<VERSION>.nomp` and
   verifies rules, tests, and CI-pinned `tsc`; abort and fix/roll back on failure).
2. Run `git add -A`, check `git status --short` + `git diff --cached --stat`, and enforce the
   canonical staging guard in [commit/SKILL.md](../commit/SKILL.md) Section 4.
3. Commit, tag (no `v`), confirm clean `git status --porcelain`, and push:
   ```bash
   git commit -m "Release <VERSION>"
   git tag -a "<VERSION>" -m "Release <VERSION>"
   git push origin HEAD && git push origin "<VERSION>"
   ```

## 5. GitHub Release & Verification (`gh`)
- **If `.github/workflows/release.yml` exists:** Never bypass with manual `gh release create`:
  1. Resolve `COMMIT_SHA=$(git rev-parse "<VERSION>^{commit}")` and find the run via `gh run list`:
     ```bash
     gh run list --workflow release.yml --commit "$COMMIT_SHA" --event push \
       --limit 1 --json databaseId,status,conclusion,url
     ```
  2. Watch via `gh run watch <run-id> --exit-status` (on failure, `gh run view <run-id> --log-failed`).
  3. Verify `gh release view "<VERSION>" --json tagName,isDraft,isPrerelease,url,assets`
     (`tagName == "<VERSION>"`, `isDraft == false`, `.nomp` assets `size > 0`).
  4. Download assets to temp dir, verify `SHA256SUMS` (if present) and
     `gh attestation verify "<asset>" --repo "$REPO" --signer-workflow "$REPO/.github/workflows/release.yml"`
     (if workflow attests), then delete temp dir.
- **If `.github/workflows/release.yml` is absent:** Never upload local binaries silently. Ask whether
  to stop at tag `<VERSION>` or create a tag-only release via `gh release create "<VERSION>"` with
  `--title "Stratomicon Files <VERSION>" --generate-notes`.
- **Report:** `git log -1 --stat`, `git tag -n -l "<VERSION>"`, `git status -sb`, and release URLs.
