# Scripts and Cross-OS Verification Reference

Load when editing `scripts/*.{py,sh,mjs}`, `tests/scripts/*.py`, `.github/workflows/ci.yml`, or
`stratomicon-files.code-workspace`.

## 1. Shared Tooling & Agent-DX CLI Flags
- **Underscore helpers** (excluded from workspace task checks in `check-rules.py`):
  - `scripts/_common.sh`: Bash platform, Python, timeout, and process-tree helpers.
  - `scripts/_common.py`: canonical `VERSION_MIRRORS`, dotfile-safe path, and config-immune git helpers.
  - `scripts/_run-script-tests.py`: parallel `unittest` runner (`start_new_session=True`, `os.killpg`).
- **Agent-DX CLI flags & env vars:**
  - `./scripts/verify.sh --paths <file...>` (via `impact-scope.py`; conflicts with `--changed`/
    `--since`/`--staged`) and `--timing`. Exports `STRATOMICON_VERIFY_DIST_NOMP=1` when
    `pack-plugin.sh` ran in the same pass.
  - `python3 -B scripts/check-rules.py [--paths <file...>] --json` and `--audit-diff <range> --json`.
  - `python3 -B scripts/impact-scope.py --reverse-deps <path> [--json]`.
  - `python3 -B scripts/bump-versions.py --check --json`.
  - `scripts/wt.sh list|ready-list|status --json` and `python3 -B scripts/wt-title.py ready-queue --json`.

## 2. Cross-OS Python, Shell & Node Test Hygiene
Enforced by `scripts/check-rules.py`:
- Pass `encoding="utf-8"` to `Path.read_text()`/`write_text()` and `newline="\n"` to `write_text()`.
- Set `sys.dont_write_bytecode = True`; run Python with `-B` and `PYTHONDONTWRITEBYTECODE=1`.
- Never call bare `"bash"`/`"sh"` in Python subprocesses (Windows WSL stubs); use
  `resolve_bash_executable()` / `run_cmd()` from `tests/scripts/shell_helpers.py` (`STRATOMICON_BASH`).
- Clear `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, and `ANTIGRAVITY_CONVERSATION_ID` in test
  subprocesses so tests never mutate live conversation titles.
- Use `"${BASH:-bash}"` and portable `python3`/`python` in `scripts/*.sh`; use
  `fileURLToPath(new URL(..., import.meta.url))` (never `.pathname`) in `tests/*.mjs`.
- Prefix Bash-to-Python `--json` pipes with `PYTHONUTF8=1` and reconfigure `sys.stdin`/`sys.stdout`
  to `encoding="utf-8", errors="replace"` for Windows `cp1252` safety.
- In `scripts/node-test-reporter.mjs`, wrap `String(value)` in `safeStringify()` because
  `String(Object.create(null))` throws `TypeError` and drops failure output.

## 3. Git-Parsing, Verify Stamps & Signal Safety
- **Dotfile-safe paths:** Never use `.lstrip("./")` (strips `.` from `.agents/`/`.github/`). Strip
  repeated `"./"` (`while cleaned.startswith("./"): cleaned = cleaned[2:]`) before `.lstrip("/")`.
- **Config-immune `git`:** Pass `-c core.quotepath=false -c diff.mnemonicPrefix=false`
  `-c diff.noprefix=false --no-ext-diff --no-color` and `--end-of-options`; reject `-`-prefixed
  ref/range args (`verify_git_commit_ref`). Parse `git status --porcelain=v1 -z -uall` via
  `parse_git_status_z` (`scripts/_common.py`), and use `%(refname:lstrip=2)` + `refs/heads/<branch>`
  in `wt.sh` so colliding `refs/tags/wt/<slug>` tags never break lookups.
- **JS static-rule scanners:** Preserve JS regex literals in `strip_js_comments()` (otherwise
  `/[//]/; eval(x);` strips live code), check `"import" in text and "(" in text` (not `"import("`)
  so `import ("...")` cannot bypass DAG/purity checks, and use `\Z` (not `$`) in Python validation
  regexes like `SEMVER_RE` to reject trailing `\n`.
- **Atomic verify stamps (`build/.verify-stamp`):** Hash `git ls-files -z --cached --others --exclude-standard`
  plus tool versions (`node`, `tsc`, `strat-plugin` fingerprint, sibling SDK/UI files), passing
  state (`absent|disabled|bin`) and `$(to_host_path "$bin")` as separate argv entries so MSYS2 does
  not mangle `bin:/c/...` into `bin;C:\...`. Encode independent `full`/`tsc` bits, refuse on
  mid-run drift (TOCTOU), and write via `mktemp` + `chmod 0644` + `mv -f`.
- **Parallel Bash & Windows timeouts:** Never pass Bash functions to external `timeout`. Probe
  `/usr/bin/timeout` with `--kill-after=1s 1 true` (rejects `timeout.exe`). Keep trap cleanup state
  (`_VERIFY_ACTIVE_PIDS`, `_VERIFY_LOG_DIR`) at script scope (never function `local`, which unwinds
  under `set -e` before `EXIT`), append each `$!` immediately on spawn, remove each PID right after
  `wait`, and use `ps -eo pid=,ppid=` in `list_child_pids`.
- **Pipefail, CLI args & Python signals:** Under `set -euo pipefail`, use
  `[[ -n "$(find ... -print -quit)" ]]` (never `find ... | grep -q .`, which `SIGPIPE` 141 flips
  false). Stop `--paths` loops on `!= -*` (not `!= --*`) so `-h` cannot bypass checks. In parallel
  Python runners (`_run-script-tests.py`), pair `threading.RLock()` with `stop_event` (resetting
  signal handlers in `on_signal`) to avoid signal-handler lock deadlock and mid-`Popen` escapes.

## 4. Workspace, CI & `strat-plugin` Guards
- `verify.sh` auto-runs `strat-plugin check .` via `STRAT_PLUGIN_BIN`, `PATH`, or `../stratomicon`
  builds (`STRAT_PLUGIN_BIN=none` skips; invalid explicit path fails closed).
- `wt.sh` / `wt-title.py` enforce `wt/<slug>`, reject reserved slugs (`all`, `list`, `discard`,
  `this`), cap HTTP reads at `1_048_576` B, support `resolve-this` and `preflight-merge --require-review`
  (`ANALYZE`/`DRAFT`/`BUILDING`/`REVIEW`/`MERGING`/`ALL: MERGING` states), fail-closed `ready-list`
  (`--allow-campaign` for single merges), and isolate batch runners via `--origin-only`.
- Top-level non-`_` `scripts/*.{sh,py}` outside `HELPER_SCRIPTS` (`wt-title.py`, `impact-scope.py`)
  MUST appear as literal repo paths in `stratomicon-files.code-workspace` (no globs). Keep
  `.github/workflows/ci.yml` pinned (`typescript@X.Y.Z`, Node 24 v7+, `timeout-minutes`, `--full`).
