---
name: update-documentation
description: >-
  Maintains AGENTS.md, docs/, README.md, CHANGELOG.md, and workspace config on doc, architecture,
  contract, or tooling changes.
---

# Updating Documentation

## 1. SSOT Map
| Doc | Authoritative Scope |
| :--- | :--- |
| `AGENTS.md` | Compact index (soft `< 12 KB`, hard `< 24,000` B): invariants, commands, routing, gotchas, Sec 5. |
| `docs/architecture.md` | Purpose, desktop scope, zero-WASM ES-module DAG, host flow, packaging, open boundaries. |
| `docs/codebase-map.md` | Unified module-to-test tables (`docs/`, `ui/`, `types/`, `scripts/`, `tests/`); no counts. |
| `docs/specs/*.md` | Normative feature, host API extension, file-op, manifest, and UI contracts. |
| `docs/guides/*.md` | Build, test, `.nomp` pack, local install, and manual verification guides. |
| `docs/decisions/` | ADRs added on demand when open design boundaries lock. |
| `README.md` | Root entry (`< 130`L): purpose, Windows/Linux scope, commands, `docs/` links. |
| `CHANGELOG.md` | Optional Keep a Changelog history via [changelog-updater](../changelog-updater/SKILL.md). |
| `stratomicon-files.code-workspace` | Hygiene, exclusions, tasks, launch configs (sync on script/test changes). |

## 2. Sync, Readability & Hygiene
1. Keep descriptive docs under `docs/`; only `AGENTS.md`, `.agents/skills/`, root `README.md` /
   `CHANGELOG.md`, `jsconfig.json`, `stratomicon-files.code-workspace`, and runtime/build roots live
   outside `docs/`. Edit only the SSOT doc; cross-link siblings instead of duplicating prose.
2. Check `wc -c AGENTS.md` (soft `< 12 KB`, hard `< 24,000` B), `wc -l README.md` (`< 130`L), and
   `python3 -B scripts/bump-versions.py --check`. Keep `AGENTS.md` Sec 5 open boundaries intact unless
   confirmed by the user.
3. Run `/verify-spec <filepath>` ([spec-verification-loop](../spec-verification-loop/SKILL.md)) after
   substantial normative `docs/specs/*.md` edits.
4. **Post-Rename Sweep:** After renaming, splitting, or retiring any module, doc, or rule ID, grep
   across `AGENTS.md`, `README.md`, `docs/`, `.agents/`, `scripts/`, `ui/`, `types/`, and `tests/`,
   and verify zero broken relative `.md` links across `docs/` and `.agents/`.
5. **Style (`P-LANG-RULES`):** Keep lines `<= 120` chars, prefer scannable tables and crisp bullets
   over prose walls, never track manual `ui/` file counts, use `##`/`###`/`####` headings, zero `---`
   outside YAML frontmatter, zero em-dashes, `:---` tables with `\|`, GitHub alerts, backticks for
   paths/symbols/flags, and generic placeholders (`<vault>`, `notes/example.nom`).
