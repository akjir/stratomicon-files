---
name: red
description: Adversarial 5-pillar audit (security, stability, speed, readability, efficiency) for Stratomicon Files Rust WASM, vanilla App Shell UI, manifest, and scripts. Triggered by /red [all|changed|<path...>].
---

# Red Team Audit & Hardening Workflow

Trigger: `/red`, `/red all`, `/red changed`, or `/red <path...>`. Enforce `AGENTS.md`, `rust-standards`, `javascript-standards`, and `docs/specs/*.md` adversarially.

## 1. Scope & Isolated Context Dispatch
Audit **every file in an isolated context window**:
1. **Single File (`/red <file>`):** Audit directly (or 1 `research` subagent) focused exclusively on that file.
2. **Multi-File / Dir / Changed (`/red <path...>`, `/red changed`):**
   - Expand dirs to hand-written `.rs`, `.js`, `.mjs`, `.css`, `.html`, `.sh`, `.py`, `plugin.nom` (exclude `target/`, `build/`, `dist/`, `node_modules/`, `*.wasm`, `*.nomp`).
   - `/red changed`: verify `git rev-parse --is-inside-work-tree` (abort if not Git); collect non-deleted tracked + untracked (`git diff --name-only --diff-filter=d HEAD -- '*.rs' '*.js' '*.mjs' '*.css' '*.html' '*.sh' '*.py' 'plugin.nom'` and `git ls-files --others --exclude-standard -- '*.rs' '*.js' '*.mjs' '*.css' '*.html' '*.sh' '*.py' 'plugin.nom'`); stop if empty.
   - Spawn **1 `research` subagent per file** (`Model: "inherit"`) with Sec 2 rules, directing `.rs` -> `.agents/skills/rust-standards/SKILL.md` (+ `references/` as needed) and `.js`/`.mjs` -> `.agents/skills/javascript-standards/SKILL.md` (+ `references/` as needed). Audit ONLY the assigned file (read external files solely to verify contracts/helpers).
3. **Full Project (`/red`, `/red all`):** 1 `research` subagent per hand-written prod file in bottom-up waves (wait per wave):
   - **Wave 1:** `wasm/src/**`
   - **Wave 2:** `ui/**`, `plugin.nom`
   - **Wave 3:** `scripts/**`

## 2. Five-Pillar Audit (Subagent Rules)
Assume the file is flawed. Enforce full `rust-standards` (`.rs`) and `javascript-standards` (`.js`/`.mjs`) PLUS Stratomicon external-plugin checks:
1. **Security:** Acyclic module DAG; `origin "external"` with zero Core-only features (`required true`, `ribbon_bottom`, `log:read`, `log:manage`, Core host actions, custom global DOM IDs); least-privilege permissions and explicit `wasm.mode`; zero host/WASI imports in `wasm/`; minimal `unsafe` isolated strictly to linear-memory ABI shim with `// SAFETY:` proofs and `MAX_GUEST_BYTES` bounds (zero `unsafe` in domain modules); zero `println!`/`eprintln!`/`dbg!`; zero `fetch()`/`EventSource`/`__TAURI__`; `P-NO-INNER-HTML`, `P-PROTO-SAFE`, `P-TRANSPORT-SECURITY`, `P-SECRET-HYGIENE`; path traversal/BiDi/control-char defense (`.`, `..`, `\0`, `%2F`, `\`, `:`, `.stratomicon/`); `.nomp` archive bounds and dev-tree exclusion; zero secrets or raw private file content in logs.
2. **Stability:** `rust-standards` Sec 4 (checked/saturating math, panic-free ABI, fuel/memory/payload bounds: `5M` fuel, `16 MiB` memory, `8 MiB` input, `1 MiB` output); `javascript-standards` Sec 4 (`dispose()` aborts `AbortController`, clears timers/listeners/observers/object URLs, invokes all `shell.register*`/`shell.on` disposers; post-`await` guards against `signal.aborted`, disposed views, vault switches, and plugin unloads; active-viewport owner and `shell.isModalOpen()` guards; graceful handling of unapproved/disabled WASM); test rigor (`P-TDD-FIRST`, `P-TEST-MIRROR`, all `M-*`, determinism).
3. **Speed, Memory & Heap:** `rust-standards` Sec 3 & `references/performance-and-memory.md` (single-pass `O(N)` JSON/path/tree logic staying comfortably within `wasmi` fuel/memory caps); `javascript-standards` Sec 4 & `references/performance-and-testing.md` (batched DOM, event delegation, incremental updates).
4. **Readability & Layout:** `rust-standards` Sec 1, 2, 4; `javascript-standards` Sec 1, 2, 4; Sentence case UI; Stratomicon CSS custom properties and plugin-scoped classes; SPDX headers; never flag file line counts (`P-FILE-SIZE`).
5. **Efficiency:** `P-NO-DEAD-CODE`, `P-NO-IGNORE`, zero external deps without approval (`P-MINIMAL-DEPS`), thin JS bridge with file-operation logic centralized in Rust WASM.

**Output Contract:** ONLY `"SECURE"` (zero nitpicks outside rules/specs) OR:
`[Security|Stability|Speed|Readability|Efficiency] <file>:<lines> | <Rule IDs> | <Trigger/Defect>`

## 3. Report, Approval & Remediation
- **Pragmatic Boundary:** Bounded required allocations (`P-BOUND-ALLOC`, `Cow::Owned` unescaped text, `format!` errors) = `"SECURE"`. Flag only unbounded (OOM/DoS/fuel exhaustion), thrashing, leaks, or avoidable waste.
- **All Clean:** Report **"SECURE"** and stop.
- **Findings:** Present one **Audit Report & Remediation Plan** and **wait for explicit user approval**: (1) **SECURE** files, (2) findings grouped bottom-up (`wasm/src/` -> `ui/` -> `plugin.nom` -> `scripts/`) with pillar, file:lines, vector, rule IDs, TDD fix + test.
- **Remediation (after approval):** 1-2 files direct; 3+ files via disjoint `self` subagents (`P-SUBAGENT-ISOLATION`) in bottom-up waves (or sequential Rust if Cargo lock contends). Per file: Red failing `M-*` tests -> Green & Refactor + diagnostic logs -> targeted tests.
- **Finalization:** Rebuild `.wasm` when `wasm/` changed, run full verification gates once at the wave barrier, report concisely, and never `git commit`.
