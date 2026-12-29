---
name: red
description: Adversarial 5-pillar audit (security, stability, speed, readability, efficiency) for Stratomicon Files vanilla ES-module Tile App Shell UI, manifest, ruleset, and scripts. Triggered by /red [all|changed|<path...>].
---

# Red Team Audit & Hardening Workflow

Trigger: `/red`, `/red all`, `/red changed`, or `/red <path...>`. Enforce `AGENTS.md`, `javascript-standards`, and `docs/specs/*.md` adversarially.

## 1. Scope & Isolated Context Dispatch
Audit **every file in an isolated context window**:
1. **Single File (`/red <file>`):** Audit directly (or 1 `research` subagent) focused exclusively on that file.
2. **Multi-File / Dir / Changed (`/red <path...>`, `/red changed`):**
   - Expand dirs to hand-written `.js`, `.mjs`, `.css`, `.html`, `.sh`, `.py`, `plugin.nom`, `rulesets/config.nom` (exclude `target/`, `build/`, `dist/`, `node_modules/`, `__pycache__/`, `*.nomp`).
   - `/red changed`: verify `git rev-parse --is-inside-work-tree` (abort if not Git); collect non-deleted tracked + untracked (`git diff --name-only --diff-filter=d HEAD -- '*.js' '*.mjs' '*.css' '*.html' '*.sh' '*.py' 'plugin.nom' 'rulesets/*.nom'` and `git ls-files --others --exclude-standard -- '*.js' '*.mjs' '*.css' '*.html' '*.sh' '*.py' 'plugin.nom' 'rulesets/*.nom'`); stop if empty.
   - Spawn **1 `research` subagent per file** (`Model: "inherit"`) with Sec 2 rules, directing `.js`/`.mjs` -> `.agents/skills/javascript-standards/SKILL.md` (+ `references/` as needed). Audit ONLY the assigned file (read external files solely to verify contracts/helpers).
3. **Full Project (`/red`, `/red all`):** 1 `research` subagent per hand-written prod file in bottom-up waves (wait per wave):
   - **Wave 1:** `plugin.nom`, `rulesets/config.nom`, `ui/file_browser_paths.js`, `ui/file_browser_sort.js`, `ui/file_browser_model.js`, `ui/fs_adapter*.js`
   - **Wave 2:** remaining `ui/**`
   - **Wave 3:** `scripts/**`

## 2. Five-Pillar Audit (Subagent Rules)
Assume the file is flawed. Enforce full `javascript-standards` (`.js`/`.mjs`) PLUS Stratomicon external-plugin checks:
1. **Security:** Acyclic ES-module DAG; `origin "external"` with zero WASM and zero Core-only features (`required true`, `ribbon_bottom`, `log:read`, `log:manage`, Core host actions, custom global DOM IDs); least-privilege permissions with fail-closed `clipboard:read`/`clipboard:write` `permission_denied` handling; zero `fetch()`/`EventSource`/`__TAURI__`; `P-NO-INNER-HTML`, `P-PROTO-SAFE`, `P-TRANSPORT-SECURITY`, `P-SECRET-HYGIENE`; vault, Windows/Linux, and `STRAT-PLUGIN-024`/`STRAT-PLUGIN-025` transfer/clipboard path traversal/BiDi/control-char defense (`.`, `..`, `\0`, `%2F`, `%5C`, `\`, `:`, `.stratomicon/`) and data-only `surfaceContext` across iframe boundaries; `.nomp` archive bounds and dev-tree exclusion; zero secrets or raw private file content in logs.
2. **Stability:** `javascript-standards` Sec 4 (`dispose()` aborts `AbortController`, clears timers/listeners/observers/object URLs, unwatches directories, invokes all `shell.register*`/`windowShell.*`/`shell.on`/`context.state.registerProvider` disposers; post-`await` guards against `signal.aborted`, disposed views, epoch races, vault-identity switches, and plugin unloads; single-flight `"cut"` consumption and sibling `.sf-item-cut` cleanup on `clipboard:changed`/`clipboard:consumed`/vault switch; `windowMounted`/`document.visibilityState`/`shell.isModalOpen()`/`contextMenu.isOpen()` guards; `Promise.resolve(shell.emit(...)).catch(() => {})` on external `plugin-bridge/1`; Settings iframe isolation from `context.state`; graceful Vault fallback before desktop permissions are approved); test rigor (`P-TDD-FIRST`, `P-TEST-MIRROR`, all `M-*`, determinism).
3. **Speed, Memory & Heap:** `javascript-standards` Sec 4 & `references/performance-and-testing.md` (batched DOM, windowed virtualization, `O(delta)` selection sync, `O(1)` lookup maps, event delegation, `trimMemory()` / `visibilitychange` cache trimming, deduplicated `windowShell` header updates).
4. **Readability & Layout:** `javascript-standards` Sec 1, 2, 4; Sentence case UI; Stratomicon Tier 2 CSS custom properties and `.sf-*` scoped classes (`z-index <= 1200`, `prefers-reduced-motion`); SPDX headers; never flag file line counts (`P-FILE-SIZE`), bounded/clear nested loops (`P-LOOP-COMPLEXITY`), 4th-level cohesive indentation, cohesive loops over 25 lines, central dispatchers over 40 lines, or omitted docs on trivial internal boilerplate (`P-FN-DOCS`).
5. **Efficiency:** `P-NO-DEAD-CODE`, `P-NO-IGNORE`, zero external deps without approval (`P-MINIMAL-DEPS`), reuse of Stratomicon's host-provided 7-namespace `context.ui` without bundled UI kit copies.

**Output Contract:** ONLY `"SECURE"` (zero nitpicks outside rules/specs) OR:
`[Security|Stability|Speed|Readability|Efficiency] <file>:<lines> | <Rule IDs> | <Trigger/Defect>`

## 3. Report, Approval & Remediation
- **Pragmatic Boundary:** Bounded required allocations (`P-BOUND-ALLOC`, error strings) = `"SECURE"`. Flag only unbounded (OOM/DoS), thrashing, leaks, or avoidable waste.
- **All Clean:** Report **"SECURE"** and stop.
- **Findings:** Present one **Audit Report & Remediation Plan** and **wait for explicit user approval**: (1) **SECURE** files, (2) findings grouped bottom-up (`plugin.nom`/`rulesets/` -> `ui/` -> `scripts/`) with pillar, file:lines, vector, rule IDs, TDD fix + test.
- **Remediation (after approval):** 1-2 files direct; 3+ files via disjoint `self` subagents (`P-SUBAGENT-ISOLATION`) in bottom-up waves. Per file: Red failing `M-*` tests -> Green & Refactor + diagnostic logs -> scoped verification (`./scripts/verify.sh --changed` or `node --test --test-force-exit --test-timeout=30000 tests/<suite>.test.mjs` with OS `timeout` and `NotificationTimeoutSeconds`). Set a `schedule` watchdog timer while waiting on waves and kill completed or wedged subagents.
- **Bounded Convergence (`P-ANTI-HANG`, `P-CONVERGENCE`):** Cap iterative audit-remediate loops at **max 3 passes** (even on open-ended hardening prompts). Pass 1 covers all 5 pillars; Pass 2+ MUST report only provable Security/Stability defects and regressions introduced by prior fixes (zero style nitpicks or speculative micro-edge-cases). If 2 consecutive passes hit the same subsystem, stop branch-level patches, decide and enforce unified root invariants across callers, then run at most one time-capped (`<= 5 min`), diff-scoped regression check on touched paths only (`python3 -B scripts/check-rules.py --audit-diff HEAD` plus hunk check; never re-read full test suites). On watchdog expiry for a scanning verifier, send a wrap-up `send_message` with a `60s` hard cap to collect verified findings immediately before termination. Stop once `SECURE`, zero confirmed defects remain, or the diff-scoped check finishes.
- **Finalization:** Run full `./scripts/verify.sh` once at the wave barrier, report concisely, and never `git commit`.
