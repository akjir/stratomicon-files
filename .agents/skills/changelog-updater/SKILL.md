---
name: changelog-updater
description: >-
  Updates CHANGELOG.md under [Unreleased] (Keep a Changelog) for end-user changes only. Skip if
  missing or internal.
---

# Changelog Updater

Maintain `CHANGELOG.md` per Keep a Changelog 1.1.0 and SemVer 2.0.0.
- **Skip:** Missing `CHANGELOG.md` (never create unless requested); fixes to unreleased code under
  `## [Unreleased]`; internal work (formatting, refactors, build/agent config, tests).
- **Include:** User-visible features, UI, file operations, host adapters, manifest permissions, or
  bug/perf fixes affecting a released version.

## Rules
1. Confirm `CHANGELOG.md` exists and changes affect users vs latest release tag; else stop.
2. Add entries ONLY under `## [Unreleased]` (insert above latest `## [X.Y.Z] - YYYY-MM-DD` if absent;
   never leave `## [Unreleased]` empty).
3. Use non-empty headings from `### Added`, `### Changed`, `### Deprecated`, `### Removed`, `### Fixed`,
   `### Security` (blank line after heading).
4. **Wording (`P-LANG-RULES`):** 1 concise sentence (8-20 words), user outcome only (no paths,
   symbols, wire formats, `O(N)`, or test names; e.g., `Added keyboard navigation for folder entries.`).
   Consolidate superseded `[Unreleased]` bullets.
