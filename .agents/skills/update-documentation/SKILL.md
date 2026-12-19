---
name: update-documentation
description: Maintains AGENTS.md, docs/ (architecture, specs, guides, decisions), and root README.md/CHANGELOG.md (if present). Activate when editing docs or changing plugin architecture, manifest, WASM ABI, file operations, or App Shell UI contracts.
---

# Updating Documentation

## 1. SSOT Map
| Doc | Authoritative Scope |
| :--- | :--- |
| `AGENTS.md` | Engineering/TDD/layout/security/logging/testing (`P-*`, `M-*`) rules + high-level plugin, WASM ABI v1, and App Shell boundaries. Keep well below `24,000` bytes; no file inventories or duplicated spec prose. |
| `docs/architecture.md` | Plugin purpose, PoC scope, Rust WASM vs vanilla App Shell UI split, Stratomicon host-mediation flow, packaging layout, and open design boundaries. |
| `docs/codebase-map.md` | Docs, `wasm/`, `ui/`, `scripts/`, and `tests/` module index and vertical-slice checklists; sync when modules, commands, or scripts move. |
| `docs/specs/*.md` | Normative feature, WASM command protocol, file-operation semantics, manifest, and UI behavior specifications (implementation-agnostic). |
| `docs/guides/*.md` | Build, test, `.nomp` packaging, local Stratomicon installation, and manual verification walkthroughs. |
| `docs/decisions/` (on demand) | Architecture Decision Records (ADRs) created when open design boundaries lock. |
| `README.md` (root, if present) | Entry point (`< 130`L): PoC purpose, supported platforms (`Windows`, `Linux`, `Android`), build/test/install commands, `docs/` links (no internal symbol lists). |
| `CHANGELOG.md` (root, if present) | Keep a Changelog user-facing release history maintained via `changelog-updater`. |
| `stratomicon-files.code-workspace` | Editor hygiene settings, exclusions, tasks, and Node test launch configs; sync whenever `scripts/`, `tests/`, `jsconfig.json`, `.gitignore` build dirs, hygiene rules, or `plugin.nom` `id` change. |

## 2. Sync & Formatting
1. Place all descriptive documentation under `docs/` (`architecture.md`, `codebase-map.md`, `specs/*.md`, `guides/*.md`, `decisions/*.md` on demand); only `AGENTS.md`, `.agents/skills/`, root `README.md`/`CHANGELOG.md` when present, `jsconfig.json`, `stratomicon-files.code-workspace`, and plugin runtime/build roots stay outside `docs/`. Update only the authoritative doc per contract (and sync `stratomicon-files.code-workspace` on tooling/script/exclusion changes); cross-link siblings instead of duplicating prose.
2. Check `wc -c AGENTS.md` (< `24,000` bytes); preserve `AGENTS.md` Sec 6 open boundaries unless the user confirms.
3. Run `/verify-spec <filepath>` (`spec-verification-loop`) after substantial normative `docs/specs/*.md` edits.
4. **Formatting (`P-LANG-RULES`):** Follow `AGENTS.md` hygiene (`##`/`###`/`####` headings, no `---` outside frontmatter, avoid `—`, `:---` tables with `\|`, GitHub alerts `> [!NOTE]`/`> [!IMPORTANT]`, backticks for paths/symbols/commands/flags/directives, copy-paste shell blocks, generic placeholders like `<vault>` or `notes/example.nom`).
