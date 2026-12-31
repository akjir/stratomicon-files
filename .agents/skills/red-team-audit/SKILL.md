---
name: red
description: >-
  Adversarial 5-pillar audit (security, stability, speed, readability, efficiency) for Stratomicon
  Files UI, contracts, and scripts. Trigger: /red [all|changed [--since <ref>]|<path...>].
---

# Red Team Audit & Hardening Workflow (`/red`)

Trigger: `/red`, `/red all`, `/red changed [--since <ref>]`, or `/red <path...>`. Enforce
`AGENTS.md`, `docs/specs/*.md`, [javascript-standards](../javascript-standards/SKILL.md), and
[stratomicon-files-dev-workflow](../stratomicon-files-dev-workflow/SKILL.md) adversarially.

## 1. Pre-Flight, Scope & Isolated Context Dispatch
Run zero-token static scans first and pass emitted cues into subagent briefs:
- `python3 -B scripts/check-rules.py --paths <targets> --json` (omit `--paths` for `/red all`)
- `python3 -B scripts/check-rules.py --audit-diff HEAD --json` (or `<ref>...HEAD` for `/red changed`)

Audit **each target file in an isolated context window**:
1. **Single File (`/red <file>`):** Audit directly or via 1 `research` subagent.
2. **Multi-File / Dir / Changed (`/red <path...>`, `/red changed [--since <ref>]`):**
   - Expand dirs to prod/tooling files (`.js`, `.mjs`, `.css`, `.d.ts`, `.sh`, `.py`, `plugin.nom`,
     `rulesets/*.nom`; exclude `tests/` unless explicit, `build/`, `dist/`, `__pycache__/`, `*.nomp`).
   - `/red changed`: verify Git repo; collect non-deleted tracked + untracked targets with
     `-c core.quotepath=false` (`diff --name-only --diff-filter=d HEAD` + `ls-files --others`)
     across `plugin.nom`, `rulesets/*.nom`, `types/*.d.ts`, `ui`, `scripts` (+ `<ref>...HEAD` for
     `--since <ref>` or clean `wt/<slug>` defaulting `<ref>` = `main`).
   - Spawn 1 `research` subagent/file (`Model: "inherit"`, max `12-16`); point JS/TS to
     [javascript-standards](../javascript-standards/SKILL.md).
3. **Full Project (`/red`, `/red all`):** Bottom-up DAG waves per `docs/architecture.md` (chunk
   `> 16` files): `Contracts` -> `ui/domain/` -> `ui/adapters/` -> `ui/ops/ & ui/views/` ->
   `ui/shell/, ui/entries/, ui/stratomicon-files.{js,css}` -> `scripts/`.

## 2. Five-Pillar Audit (Subagent Rules)
Assume the file is flawed. Cross-check `AGENTS.md`, `docs/specs/*.md`, `javascript-standards`, and
`stratomicon-files-dev-workflow/references/{host-sandbox-and-clipboard,scripts-and-verification}.md`:
1. **Security:** Acyclic DAG; DOM-free `ui/domain/`; isolated `files-settings`; `origin "external"`,
   zero WASM/Core-only APIs, fail-closed `permission_denied`; zero `fetch()`/`EventSource`/`__TAURI__`;
   `P-NO-INNER-HTML`/`P-PROTO-SAFE`/`P-TRANSPORT-SECURITY`/`P-SECRET-HYGIENE`/`P-BOUND-ALLOC`/`P-NO-REDOS`;
   vault/OS/`local_path` bounds; `023`/`024`/`025` sandbox rules; symlink/dot File handling skips;
   `thumbnails`/`previews` validation (no raw-byte fallback); `.nomp` bounds; script quoting & `wt/` guards.
2. **Stability:** `dispose()`/`AbortController` teardown; post-`await` abort/epoch/vault-switch guards;
   `isAuthorizedInteractive()` & `userActivation` order; single-flight Cut + `cutKeys` sync;
   `shell.emit` `.catch(() => {})`; overlay/visibility guards; lazy `import()` symmetry & re-entrancy;
   virtualizer drain; `fs_adapter_vault_bridge.js` sync; cross-OS scripts; primitive `node:assert/strict`.
3. **Speed & Memory:** Batched DOM, virtualization `> 200`, `O(delta)` selection, `O(1)` maps, host
   thumbnail pool (`max 4`, LRU, `trimMemory`/`restoreTrimmed`), diffed `settings.watch`, `< 64 KiB` state.
4. **Readability & Layout:** Sentence case, Tier 2 CSS & `.sf-*` (`z-index <= 1200`, reduced motion,
   `:focus-visible`, `flex: 0 0 auto` settings card, `touch-action: none` drag handles), SPDX headers,
   SDK `.d.ts` parity, `strictNullChecks: false` JSDoc. Never flag line counts or clear bounded loops.
5. **Efficiency:** `P-NO-DEAD-CODE`, `P-NO-IGNORE`, `P-MINIMAL-DEPS`, host `context.ui` and shared
   codec/`scripts/_common.*`/`impact-scope.py` reuse.

**Output Contract:** ONLY `"SECURE"` OR:
`[Security|Stability|Speed|Readability|Efficiency] <file>:<lines> | <Rule IDs> | <Trigger/Defect>`

## 3. Report, Approval & Remediation
- **Pragmatic Boundary:** Bounded required allocs (`P-BOUND-ALLOC`) = `"SECURE"`. All clean -> `"SECURE"`.
- **Findings:** Present one bottom-up **Audit Report & Remediation Plan** and **wait for user approval**.
- **Remediation:** 1-2 files direct; 3+ via disjoint `self` subagents (`P-SUBAGENT-ISOLATION`) with
  cross-boundary handoffs reconciled before `tsc`/`node --test`. Never test in the same turn as
  edits; never `npx tsc`. Wrap Linux ad-hoc runs in `systemd-run --user --scope -p MemoryMax=4G` +
  `timeout` + `NotificationTimeoutSeconds`; use `schedule` watchdogs and kill finished/wedged agents.
- **Convergence (`P-CONVERGENCE`):** Max **3 passes**. Pass 2+ reports only provable Security /
  Stability defects and regressions. After 2 hits in one subsystem, enforce root invariants and run
  at most one `<= 5 min` diff check (`check-rules.py --audit-diff HEAD --json`). Watchdog -> `60s`
  wrap-up `send_message`.
- **Finalization:** `./scripts/verify.sh --changed --mode merge` (or `./scripts/verify.sh` for
  multi-wave); never `git commit`.
