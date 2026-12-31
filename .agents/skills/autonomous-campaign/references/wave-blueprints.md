# Autonomous Campaign Wave Blueprints and Subagent Contracts

Reference for [SKILL.md](../SKILL.md). Narrow slices when running smaller than `scope=all`.

## 1. Phase 1: 6-Slice Read-Only Audit Partition
Spawn parallel `research` subagents (`Model: "inherit"`, `6 min` watchdog, cap `12-15` verified
findings each with `file:lines`, proof, fix + TDD test):
- **Slice 1 (`Domain & Contracts`):** `plugin.nom`, `rulesets/`, `types/*.d.ts`, `ui/domain/**`
  Lenses: Path/BiDi security, 100% DOM-free `ui/domain/`, `O(N^2)`, virtualizer, codecs, SDK `.d.ts`.
- **Slice 2 (`FS Adapters`):** `ui/adapters/**`
  Lenses: `systemFs`/Vault fallback, symlink/dot File handling, `fs_adapter_vault_bridge.js`, bounds.
- **Slice 3 (`Ops & Thumbnails`):** `ui/ops/**` (incl. `file_browser_inspector_loader.js`)
  Lenses: `STRAT-PLUGIN-025` Cut/`cutKeys`, `local_path`, batch rename cycles, jobs, `createPool`/LRU.
- **Slice 4 (`Views & CSS`):** `ui/views/**` (incl. `file_browser_preview_modal.js`), CSS
  Lenses: Safe DOM, virtualizer/observer reuse, `O(delta)` selection, lazy modals, Tier 2 CSS tokens.
- **Slice 5 (`Shell & Entries`):** `ui/shell/**` (incl. `file_browser_transfer_hit_test.js`),
  `ui/entries/**`, `ui/stratomicon-files.js`
  Lenses: Per-slot isolation, `isAuthorizedInteractive()`, `023`/`024` menus/DnD, state `< 64 KiB`,
  `dispose()` teardown.
- **Slice 6 (`Scripts & Packaging`):** `scripts/**` (incl. `_common.*`, `_run-script-tests.py`),
  `tests/scripts/**`, `tests/package_parity.test.mjs`, `.github/workflows/ci.yml`, workspace config
  Lenses: Cross-OS hygiene, dotfile paths, config-immune `git`, `.nomp` parity, stamps, primitive asserts.

## 2. Phase 3: Disjoint Write Waves (`12 min` Watchdog Each)
Assign each concurrent `self` subagent an explicit `WRITE SET ONLY` allowlist and exclusions:
- **Wave 1:** `1A` (`ui/domain/**` +
  `tests/file_browser_{model,workspace,virtualizer,navigation_helpers,menus}.test.mjs`),
  `1B` (`ui/adapters/**` + `tests/fs_adapter.test.mjs`).
- **Wave 2:** `2A` (`ui/ops/**` incl. `file_browser_inspector_loader.js` +
  `tests/file_browser_{ops,jobs,transfer,clipboard,thumbnails,batch_rename}.test.mjs`),
  `2B` (`ui/views/**` incl. `file_browser_preview_modal.js`, `ui/stratomicon-files.css` +
  `tests/file_browser_{views,context_menu,compress_dialog}.test.mjs`).
- **Wave 3:** `3A` (`ui/shell/**` incl. `file_browser_transfer_hit_test.js`, `ui/entries/**`,
  `ui/stratomicon-files.js`, `plugin.nom`, `rulesets/config.nom` + shell/lifecycle/drag/state/sandbox/arch tests),
  `3B` (`scripts/**`, `tests/scripts/**`, `tests/package_parity.test.mjs`).

**Write-Subagent Contract:**
- Enforce SPDX headers, 5-part ES layout, zero `export * from`/`innerHTML`, acyclic DAG, DOM-free
  `ui/domain/`, Tier 2 CSS tokens, Sentence case UI, `strictNullChecks: false` JSDoc + `@param {T | null} [arg]`.
- Project DOM/mock/cyclic objects to primitives before `node:assert/strict` `equal`/`deepEqual`.
- Run targeted tests under `MemoryMax=4G`; report **Cross-Boundary Items Outside Write Set**
  (`types/*.d.ts`, `EXPECTED_RUNTIME_FILES`, sibling tests, shared CSS, docs) to parent. Never bump
  `plugin.nom` or run `git commit`.

## 3. Memory-Capped Barrier Commands
```bash
# Wave 1 / 2 / 3 Barrier (Parent)
systemd-run --user --scope -p MemoryMax=4G -- bash -c '
set -euo pipefail
timeout 60 python3 -B scripts/check-rules.py
timeout 60 tsc --noEmit -p jsconfig.json
timeout 180 node --test --test-force-exit --test-timeout=60000 \
  --test-reporter=./scripts/node-test-reporter.mjs tests/*.test.mjs
timeout 60 python3 -B scripts/impact-scope.py --verify-coverage
'

# Phase 4 Diff Audit & Phase 5 Drift Check
timeout 60 python3 -B scripts/check-rules.py --audit-diff HEAD --json || true
echo "AGENTS.md: $(wc -c < AGENTS.md) B; README.md: $(wc -l < README.md) L"
timeout 60 python3 -B scripts/bump-versions.py --check --json

# Phase 6 Final Full Gate
systemd-run --user --scope -p MemoryMax=4G -- bash -c '
set -euo pipefail
timeout 300 bash scripts/verify.sh --full --timing
timeout 60 python3 -B scripts/impact-scope.py --verify-coverage
git diff --check && git diff --shortstat
'
```
