# Stratomicon Files AI Agent Rules

> [!IMPORTANT]
> Place all descriptive documentation under `docs/` (`architecture.md`, `codebase-map.md`, `specs/*.md`, `guides/*.md`, and `decisions/*.md` on demand); only `AGENTS.md`, `.agents/skills/`, root `README.md`/`CHANGELOG.md` (when present), `jsconfig.json`, `stratomicon-files.code-workspace`, and plugin runtime/build roots (`plugin.nom`, `rulesets/`, `ui/`, `assets/`, `scripts/`, `tests/`, `types/`) stay outside `docs/`. Sync this file, `docs/`, and `stratomicon-files.code-workspace` when architecture, manifest, host APIs, UI contracts, scripts, tests, exclusions, or editor tooling change. Keep well below `24,000` bytes.

## 1. Core Principles & Workflow
- **Scope:** External (`origin "external"`) desktop dual-pane file explorer plugin for Stratomicon (`Windows` and `Linux`; mobile and macOS out of scope for now). Modeled on Folio, Omafile (`omarchy-omafile`), and Norton Commander using Stratomicon's vertical viewport split, pane-aware tabs, pure vanilla ES modules (`ui/` and reusable `ui/kit/`), and host-mediated filesystem adapters (zero WASM; see `docs/decisions/0001-desktop-explorer-and-host-boundaries.md` and `docs/decisions/0002-adopt-strat-plugin-030-and-system-fs.md`). Never bundled into Stratomicon Core or its compile-time SHA-256 whitelist.
- **TDD (`P-TDD-FIRST`):** Red-Green-Refactor (failing test -> minimal code -> refactor, gates green) for all UI kit controllers, path/model helpers, FS adapters, views, manifest rules, and fixes.
- **Language & Hygiene (`P-LANG-RULES`):** Concise, factual English (ASD-STE100 80%) across responses, code, comments, docs, tests, skills, errors, commits. Forbid emojis, filler, marketing adjectives, greetings, `---` outside YAML frontmatter; avoid `—`. Strict Sentence case for UI strings (first word + proper nouns/acronyms: `WASM`, `ID`, `URL`, `PDF`, `UTF-8`, `JSON`, `SVG`, `OS`). LF (`\n`), single EOF newline, zero trailing whitespace.
- **Version Control:** NEVER commit unless explicitly instructed. Keep SemVer 2.0.0 aligned across `plugin.nom` and `rulesets/config.nom` (version `0.1.0` stays pinned until the user instructs a bump); Git tags omit leading `v` (`0.1.0`).
- **Dependencies (`P-MINIMAL-DEPS`):** Keep `ui/` and `ui/kit/` pure vanilla HTML/CSS/ES-module JS (zero frontend build step, zero runtime npm packages, Node built-in test runner). NEVER add frontend or build dependencies without asking the user first.
- **Modularity & Hygiene (`P-VERTICAL-CLARITY`, `P-FILE-SIZE`, `P-CLASS-COHESION`, `P-NO-NESTED-LOOPS`, `P-NO-ABBREV-VARS`, `P-FN-DOCS`, `P-NO-DEAD-CODE`, `P-NO-IGNORE`, `P-LICENSE-HEADER`):** Split production files strictly by domain/UI responsibility (review splits if file >~800L or JS closure >~300L; never split arbitrarily for line count); range-read large files. Enforce flat flow (`<= 3` indent, no nested loops, `< 25`L loops, `< 40`L dispatchers/builders), no JS `export * from` barrels, no abbreviated vars, JSDoc on all prod items, zero dead code (delete orphans in same edit; preserve logic/signatures/errors/test semantics on refactors), zero prod `@ts-ignore`/`eslint-disable`, and the 2-line SPDX header (`SPDX-License-Identifier: GPL-3.0-or-later` + `Copyright (C) 2026 Stefan Stark` + blank line; `//` in `.js`/`.mjs`/`.d.ts`, `#` after shebang in `.sh`/`.py`).

## 2. Plugin Architecture & Stratomicon Host Boundaries
Strict unidirectional ES-module DAG (`P-ACYCLIC-DAG`, `0` circular SCCs across `ui/` and `ui/kit/`; host contracts defined in Stratomicon's `docs/specs/strat-plugin-spec-0.3.0.md`, `docs/specs/ui-framework.md`, and `docs/guides/plugins.md`):

- **Canonical Runtime Package Layout:**
  - `plugin.nom` directly at package root (mandatory for unpacked directory and `.nomp` ZIP parity; never wrap inside a subfolder in `.nomp`).
  - `rulesets/config.nom` for declarative `STRAT-RULESET 0.5.0` configuration validation.
  - `ui/` for vanilla ES-module plugin modules (`ui.entry`), standalone reusable UI kit (`ui/kit/`), and scoped CSS (`ui.styles`).
  - `assets/` (optional) for static read-only runtime assets.
  - Development trees (`docs/`, `scripts/`, `tests/`, `types/`, `dist/`, `node_modules/`, hidden dot-entries, `*.nomp`) stay excluded from packaged `.nomp` archives.
  - Package bounds: `.nomp <= 32 MiB`, `<= 512` entries, `plugin.nom <= 256 KiB`, UI asset `<= 4 MiB`, ZIP `Stored` (`0`) or `Deflate` (`8`) only, zero symlinks, zero ASCII case-folded duplicate paths.
- **External Origin & Trust Invariants:**
  - Declare `origin "external"` and NEVER declare `required true`, `ribbon_bottom`, `log:read`, or `log:manage` (rejected by Stratomicon with `PluginError::OriginMismatch`).
  - Request least-privilege manifest permissions valid in `STRAT-PLUGIN 0.3.0` (`config:read`, `config:write`, `file:read`, `file:write`, `system_fs:read`, `system_fs:write`, `system_fs:trash`, `os:launch`). Keep zero WASM (`RiskLevel::High`, `host_access`, explicit hash-pinned approval per desktop permission in Settings -> Plugins).
- **Host-Mediated Filesystem Operations (`P-IO-ISOLATION`, `P-TRANSPORT-BOUNDARY`):**
  - Execute all filesystem reads and mutations strictly through `ui/fs_adapter.js` (auto-detecting Stratomicon's desktop `context.systemFs` API once `system_fs:read` is approved, with clean Vault fallback in `ui/fs_adapter_vault.js` backed by `context.transport` and `context.files`).
  - NEVER call `fetch()`, `EventSource`, or `window.__TAURI__`, and NEVER perform direct OS I/O or bypass Stratomicon's sandbox.

## 3. App Shell & Frontend Standards
Activate [`.agents/skills/javascript-standards/SKILL.md`](.agents/skills/javascript-standards/SKILL.md) for all `.js`/`.mjs` work. Deltas:
- **Shell Integration:** Export `activate(context)` returning `{ dispose() }` (omit `ui.tag_name`). Register `ribbon`, `viewport` (`tabs: true`, `splittable: true`, `default: false`, `mount({ container, paneId })`, `onFocusPane(paneId)`, `onExternalFileDrop(payload)`), `left_panel`, `left_panel_footer`, `right_panel`, `status_bar`, and `settings`. Never set `default: true` on an external viewport to displace Core defaults, never pass custom global DOM IDs, and never call Core-only host actions (`openVault`, `openVaultSwitcher`, `rebuildIndex`, `setTheme`, `toggleTheme`).
- **Owner, Modal & Platform Guards:** Call `setStatus`, `setTabsState`, `setViewportSplit`, `setFocusedViewportPane`, `setPanelOpen`, `activatePanelView`, `showContextMenu`, and `closeSettings` only while owning the active Viewport; check `shell.isModalOpen()` and local overlay state before acting on `keydown` shortcuts or container `contextmenu` handlers; gate desktop-only explorer reveal via `shell.getPlatformCapabilities()`.
- **Safe DOM, SVG Placeholders & Theme Reuse:** Build DOM and SVG placeholders exclusively with `createElement`, `createElementNS`, `textContent`, `DocumentFragment`, `replaceChildren`, `shell.createIcon`, and `shell.showContextMenu`. Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`, or `new Function`. Style using Stratomicon CSS custom properties (`--bg`, `--workspace-bg`, `--chrome-bg`, `--surface`, `--surface-alt`, `--surface-hover`, `--border`, `--border-subtle`, `--text`, `--text-muted`, `--accent`, `--accent-soft`, `--success`, `--warn`, `--danger`, `--shadow-popover`, `--radius`, `--radius-sm`, `--font-sans`, `--font-mono`) and plugin-scoped `.sf-*`/`.skit-*` classes only.
- **Reactive Events & Teardown:** Subscribe to `shell.on("core:...")` (`core:file:*`, `core:folder:*`, `core:entity:*`, `core:document:*`, `core:fs:changed`, `core:vault:*`, `core:config:changed`, `core:plugins:changed`, `core:resync`) and Shell events (`viewport:changed`, `viewport:split-changed`, `viewport:focus-changed`, `panel:toggled`, `vault:opened`). On `dispose()`, abort the lifecycle `AbortController`, clear timers, cancel active search jobs, dispose drag and overlay controllers, unwatch directories, unmount surfaces, and call every disposer returned by `shell.register*` and `shell.on`. Guard all post-`await` writes against `signal.aborted`, disposed views, epoch races, and vault switches.

## 4. Security, Diagnostics & Verification
- **Path & Input Validation (`P-TRANSPORT-SECURITY`, `P-SECRET-HYGIENE`):** Validate vault-relative paths (forward slashes, no `.`/`..`/`\`/`:`/`%2F`/`%5C`/`.stratomicon`) and desktop Windows/Linux paths (no `.`/`..`/NUL/C0/DEL/C1/BiDi overrides) in `ui/file_browser_paths.js` before any navigation or host call. Never log secrets or raw private file content.
- **Diagnostic Logging:** Emit structured events through `context.log` (`debug`/`info`/`warn`/`error`/`event`); core stamps `PLUGIN:<id>`. Gate high-volume `debug` logs and forbid `console.log`/`console.info`.
- **Project Tests (plus skill `M-*`):**
  - `M-KIT-TESTS`: `ui/kit/` dual-pane tab state, multi-select + marquee geometry, pointer drag Move/Copy/cancel, overlay modals/popovers, shortcut guards (`tests/kit_controllers.test.mjs`).
  - `M-PATH-EDGE-TESTS` & `M-DELIM-INJECT-TESTS`: vault + Windows/Linux path traversal, BiDi/control chars, `.stratomicon`, `ext:` search, 5-mode sort, config prototype-pollution safety (`tests/file_browser_model.test.mjs`).
  - `M-ADAPTER-TESTS`: Vault v1 fallback projection + mutations and desktop `context.systemFs` upgrade path (`tests/fs_adapter.test.mjs`).
  - `M-SHELL-LIFECYCLE-TESTS`: 7-surface lifecycle, vertical split, Norton Commander `F5`/`F6`, cross-pane drag-and-drop, modal/owner guards, XSS inertness, and `dispose()` teardown (`tests/shell_lifecycle.test.mjs`).
  - `M-PACKAGE-PARITY-TESTS`: `plugin.nom`, `rulesets/config.nom`, deterministic `.nomp` ZIP/SHA-256 parity, dev-file exclusion, and `stratomicon-files.code-workspace` tooling drift checks (`tests/package_parity.test.mjs`).
- **Parallel Subagents (`P-SUBAGENT-ISOLATION`):** Disjoint `Write Set`s per concurrent write subagent; verify assigned targets per subagent, then run full gates once at wave barrier.
- **Gates:** Run `./scripts/verify.sh` after every code change (`./scripts/verify.sh --fast` in inner TDD loops), plus `tsc --noEmit -p jsconfig.json` when available.

## 5. Remaining Open Design Boundaries
Never silently freeze without explicit user confirmation recorded in `docs/`:
- Real file preview implementation strategy (currently deferred behind SVG placeholders).
- Shell Region 7 (`bottom_panel`) usage until Stratomicon wires `UiRegion::BottomPanel` into `frontend/shell_plugins.js`.
