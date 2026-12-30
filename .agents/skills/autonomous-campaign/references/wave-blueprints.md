# Autonomous Campaign Wave Blueprints and Subagent Contracts

Reference material for [SKILL.md](../SKILL.md). Adjust slice boundaries to match the requested scope when running narrower than `scope=all`.

## 1. Phase 1: 6-Slice Parallel Read-Only Audit Partition

Spawn `research` subagents (`Model: "inherit"`) in parallel with a `6 min` watchdog. Cap each auditor to `12-15` verified high-impact findings with exact `file:lines`, proof from code, and concrete fix + TDD test.

| Slice | Role | Assigned Scope | Primary Audit Lenses |
| :--- | :--- | :--- | :--- |
| 1 | `Domain and Contracts Auditor` | `plugin.nom`, `rulesets/config.nom`, `types/*.d.ts`, `ui/domain/**` | Path/URI/BiDi/control-char security, `ui/domain/` purity, `O(N^2)` sort/search/filter scans, virtualizer geometry, transfer/clipboard codecs, SDK type parity |
| 2 | `FS Adapters and Bridge Auditor` | `ui/adapters/**` | Host mediation (`context.systemFs` / Vault fallback), symlink & dot-segment File-handling routing, `fs_adapter_vault_bridge.js` index sync, `permission_denied` fail-closed, UTF-8/conflict bounds |
| 3 | `Ops, Clipboard and Thumbnails Auditor` | `ui/ops/**` | `STRAT-PLUGIN-025` single-flight cut & `cutKeys` sync, `local_path` reveal-only links, batch rename cycle/rollback, job cancellation, central `createPool` thumbnails & Tier B preview URL/LRU/trim guards |
| 4 | `Views, Modals and CSS Auditor` | `ui/views/**`, `ui/stratomicon-files.css` | Safe DOM (`P-NO-INNER-HTML`), virtualizer & `IntersectionObserver` reuse, `O(1)`/`O(delta)` selection & scroll stability, lazy modal re-entrancy, Tier 2 tokens, `:focus-visible`, `z-index <= 1200`, reduced motion |
| 5 | `Shell, Runtime and Entries Auditor` | `ui/shell/**`, `ui/entries/**`, `ui/stratomicon-files.js` | Per-slot entrypoint closure isolation, `plugin-bridge/1` `isAuthorizedInteractive()` ordering, `STRAT-PLUGIN-023`/`024` menus/DnD, `windowShell.registerStateProvider` `< 64 KiB`, `observeTileVisibility`, `dispose()` / `AbortController` teardown |
| 6 | `Scripts, Packaging and Tests Auditor` | `scripts/**`, `tests/scripts/**`, `tests/package_parity.test.mjs`, `.github/workflows/ci.yml`, `stratomicon-files.code-workspace` | Cross-OS Linux/Windows Bash & Python hygiene, dotfile-safe path normalization, config-immune `git diff`, `.nomp` archive bounds & parity, atomic verify stamps, safe `node:assert/strict` primitive assertions |

## 2. Phase 3: Disjoint Write-Wave Blueprints

Every concurrent write subagent MUST receive an explicit `WRITE SET ONLY` allowlist and explicit exclusions so zero merge conflicts can occur.

### Wave 1: Domain & Adapters (2 Disjoint `self` Subagents, `12 min` Watchdog)
- **1A (`Domain & Pure Models`):** `ui/domain/**` + `tests/file_browser_{model,workspace,virtualizer,navigation_helpers,menus}.test.mjs`
- **1B (`Filesystem Adapters`):** `ui/adapters/**` + `tests/fs_adapter.test.mjs`

### Wave 2: Ops, Views & CSS (2 Disjoint `self` Subagents, `12 min` Watchdog)
- **2A (`Operations, Clipboard & Thumbnails`):** `ui/ops/**` + `tests/file_browser_{ops,jobs,transfer,clipboard,thumbnails,batch_rename}.test.mjs`
- **2B (`Views, Modals & CSS`):** `ui/views/**`, `ui/stratomicon-files.css` + `tests/file_browser_{views,context_menu,compress_dialog}.test.mjs`

### Wave 3: Shell, Entrypoints & Tooling (2 Disjoint `self` Subagents, `12 min` Watchdog)
- **3A (`Shell Runtime & Entrypoints`):** `ui/shell/**`, `ui/entries/**`, `ui/stratomicon-files.js`, `plugin.nom`, `rulesets/config.nom` + `tests/{file_browser_actions_and_interactions,file_browser_hardening_coordination,file_browser_lifecycle_hardening,file_browser_transfer_drag,file_browser_workspace_state,shell_iframe_sandbox,shell_lifecycle,shell_lifecycle_features,architecture_optimization}.test.mjs`
- **3B (`Tooling & Packaging`):** `scripts/**`, `tests/scripts/**`, `tests/package_parity.test.mjs`

**Mandatory JS/CSS/Tooling Write-Subagent Contract:**
- Enforce 2-line SPDX header on `.js`/`.mjs`/`.d.ts`/`.py`/`.sh`, 5-part ES-module layout, zero `export * from`, zero `innerHTML`/unsafe sinks, strict `ui/` unidirectional DAG and `ui/domain/` purity, Tier 2 CSS tokens only (zero retired density tokens), Sentence case UI copy, and compatibility with `jsconfig.json` (`strictNullChecks: false`) plus explicit `@param {T | null} [arg]` JSDoc on `= null` defaults.
- **Safe assertions:** Never pass DOM/mock nodes, documents, or large/cyclic objects directly to `assert.equal`/`assert.strictEqual`/`assert.deepEqual`/`assert.deepStrictEqual`; always project to booleans or primitives first.
- Run targeted Node tests under `systemd-run --user --scope -p MemoryMax=4G -- timeout 60 node --test --test-force-exit --test-timeout=30000 <suites>` (or `timeout 60 python3 -B -m unittest <suite>` for Python scripts).
- **Cross-Boundary Items Outside Write Set:** Explicitly list any out-of-write-set mirrors (`types/stratomicon-plugin-sdk.d.ts`, `types/stratomicon-files-local.d.ts`, `EXPECTED_RUNTIME_FILES` in `tests/package_parity.test.mjs`, sibling test assertions, shared CSS classes, docs/manifests) in the completion message so the parent reconciles them immediately at the wave barrier.
- Never bump `plugin.nom` version or run `git commit`.

## 3. Standard Memory-Capped Barrier Commands

### Wave 1, Wave 2 & Wave 3 Barrier (Parent)
```bash
systemd-run --user --scope -p MemoryMax=4G -- bash -c '
set -euo pipefail
timeout 60 python3 -B scripts/check-rules.py
timeout 60 tsc --noEmit -p jsconfig.json
timeout 180 node --test --test-force-exit --test-timeout=60000 \
    --test-reporter=./scripts/node-test-reporter.mjs tests/*.test.mjs
timeout 60 python3 -B scripts/impact-scope.py --verify-coverage
'
```

### Phase 4 Pass 2 Diff-Audit (Parent)
```bash
timeout 60 python3 -B scripts/check-rules.py --audit-diff HEAD || true
```

### Phase 5 Drift Grep (Parent)
```bash
echo "ui runtime files: $(find ui -type f | wc -l)"
echo "node tests: $(ls tests/*.test.mjs | wc -l)"
echo "AGENTS.md bytes: $(wc -c < AGENTS.md); README.md lines: $(wc -l < README.md)"
timeout 60 python3 -B scripts/impact-scope.py --verify-coverage
```

### Phase 6 Final Full Gate (Parent)
```bash
systemd-run --user --scope -p MemoryMax=4G -- bash -c '
set -euo pipefail
timeout 300 bash scripts/verify.sh --full
timeout 60 python3 -B scripts/impact-scope.py --verify-coverage
git diff --check
git diff --shortstat
'
```
