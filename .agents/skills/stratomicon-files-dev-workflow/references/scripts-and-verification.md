# Scripts, Cross-OS Verification, and Parallel Wave Invariants

Load when editing `scripts/*.{py,sh,mjs}`, `tests/scripts/*.py`, `.github/workflows/ci.yml`, `stratomicon-files.code-workspace`, or orchestrating parallel multi-agent waves.

## 1. Cross-OS Python, Shell, and JS Test Hygiene
- **Python scripts and tests (`scripts/*.py`, `tests/scripts/*.py`, enforced by `scripts/check-rules.py`):**
  - Always pass `encoding="utf-8"` to `Path.read_text()`/`write_text()` and `newline="\n"` to `write_text()`.
  - Set `sys.dont_write_bytecode = True` at module top level and invoke Python with `-B` and `PYTHONDONTWRITEBYTECODE=1` in shell scripts, subprocesses, and workspace tasks (`unittest discover` and child workers otherwise write `__pycache__/*.pyc` on import).
  - Never call bare `"bash"` or `"sh"` in `subprocess.*`/`run_cmd` (resolves to Windows `System32`/`WindowsApps` WSL stubs); import `resolve_bash_executable()` and `run_cmd()` from `tests/scripts/shell_helpers.py` and honor `STRATOMICON_BASH`.
  - Clear `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, and `ANTIGRAVITY_CONVERSATION_ID` in subprocess test harnesses so tests never mutate live Antigravity conversation titles.
- **Shell scripts (`scripts/*.sh`) and Node tests (`tests/*.mjs`):**
  - Invoke `"${BASH:-bash}"` and resolve `python3`/`python` portably in `scripts/*.sh`.
  - In `tests/*.mjs`, use `fileURLToPath(new URL(..., import.meta.url))` instead of `.pathname` (breaks on Windows drive paths `/C:/...`).

## 2. Git-Parsing, Verify Stamps, and Parallel Signal Safety
- **Dotfile-safe path normalization:** Never normalize repo-relative paths with `.lstrip("./")` (treats `"./"` as a character set and strips leading `.` from `.agents/` and `.github/`). Strip repeated `"./"` prefixes (`while cleaned.startswith("./"): cleaned = cleaned[2:]`) before `.lstrip("/").rstrip("/")`.
- **Config-immune `git diff` and porcelain parsing:** Every script parsing `git diff` (`check-rules.py`, `impact-scope.py`, `bump-versions.py`) MUST pass `-c core.quotepath=false -c diff.mnemonicPrefix=false -c diff.noprefix=false` and `--no-ext-diff --no-color`. Parse `git -c core.quotepath=false status --porcelain=v1 -uall` by stripping the 3-char status prefix, unquoting paths, and checking both `old -> new` rename endpoints.
- **Cross-commit verify stamps and TOCTOU safety (`scripts/verify.sh`):**
  - Keep `compute_workspace_stamp()` hashing exact workspace tree content (`git ls-files -z --cached --others --exclude-standard` paths excluding `build/.verify-stamp*`, symlink targets or executable bits, and chunked SHA-256 bytes) with an explicit subprocess timeout and fail-closed non-zero exit when `git ls-files` fails, so `pre-push` hooks reuse Step 4 stamps across `git commit`.
  - Encode each gate capability independently (`full`, `tsc`), capture a pre-run hash, refuse to stamp if the tree changed mid-run or pre-hash is empty, and write `build/.verify-stamp` atomically via `mktemp` plus `mv -f`.
- **Parallel Bash tracks, timeouts, and Windows Git Bash hygiene (`scripts/verify.sh`):**
  - Never pass Bash shell functions to external `timeout` / `run_with_timeout` (external binaries cannot invoke shell functions; bound timeouts inside the invoked tool instead).
  - On Windows Git Bash, probe candidate `timeout` binaries (checking `/usr/bin/timeout` first) with `--kill-after=1s 1 true` so `C:\Windows\System32\timeout.exe` is never selected.
  - Trap `INT` (`exit 130`) and `TERM` (`exit 143`) via explicit signal handlers that terminate multi-command subshell descendant trees bottom-up (`kill_process_tree` with bounded recursion, `kill -0` pre-check, `SIGKILL` escalation, and `wait` before `rm -rf`), clear each track PID variable immediately after `wait`, and disarm `EXIT`/`INT`/`TERM` traps after parallel phases to prevent PID-reuse kills.
  - Guard post-`wait` log reads with `[[ -f "$log" ]]`, respect `QUIET_MODE != "true"` (`--verbose`), strip trailing `\r` (`${var%$'\r'}`) from hook stdin and pipe records, and launch POSIX Python `unittest` shards with `start_new_session=True` plus `os.killpg` cleanup.

## 3. Workspace, CI Parity, and Parallel Multi-Agent Waves
- **Workspace and CI parity (`scripts/check-rules.py`) and `strat-plugin` CLI guards:**
  - `scripts/verify.sh` automatically runs `strat-plugin check .` (manifest, CSS/JS lint, Stage 8 repository hygiene parity including LF/EOF/trailing-whitespace/no-`export * from`/no-raw-DOM-assertion checks, and no committed `.nomp` or stray `config.nom`) whenever `strat-plugin` is resolved via `STRAT_PLUGIN_BIN`, `PATH`, or sibling `../stratomicon` build directories (`STRAT_PLUGIN_BIN=none` skips it; invalid explicit `STRAT_PLUGIN_BIN` fails closed). Note that `strat-plugin dev` also runs `check_plugin_directory` before syncing `<vault>/.stratomicon/plugins/<id>` by default (`--no-check` opt-out).
  - `scripts/wt.sh` and `scripts/wt-title.py` enforce local-only `wt/<slug>` branches, reject reserved `/wt-merge` subcommand slugs (`all`, `list`, `discard`), cap ConversationService HTTP reads at `1_048_576` bytes, classify `ready-list` fail-closed (excluding `WTC: MERGE:` campaigns, running/active/merging/dirty/rebasing/upstream/unbound branches), and isolate batch-runner titles via `--origin-only` / `--skip-current`.
  - Every top-level `scripts/*.{sh,py}` file not listed in `HELPER_SCRIPTS` (`scripts/wt-title.py`, `scripts/impact-scope.py`) MUST be referenced by a task in `stratomicon-files.code-workspace` (consistent across Linux and Windows without relying on `os.X_OK`).
  - Keep workspace task path tokens as literal repository files (avoid glob tokens like `-p test_*.py`).
  - Keep `.github/workflows/ci.yml` pinned (`typescript@X.Y.Z`, Node 24 v7+ actions, explicit `timeout-minutes`, `./scripts/verify.sh --full`) and keep `scripts/impact-scope.py` reaching every `tests/*.test.mjs` file automatically.
- **Parallel multi-agent wave barriers (`P-SUBAGENT-ISOLATION`, `P-ANTI-HANG`):**
  - Assign strictly disjoint `Write Set`s per concurrent write subagent, set a `schedule` watchdog timer while waiting, and terminate completed or wedged subagents.
  - Have disjoint JS/UI write subagents report any cross-boundary string, CSS token, `types/stratomicon-plugin-sdk.d.ts`, `types/stratomicon-files-local.d.ts`, or manifest/mirror updates outside their write set in their completion message so the parent reconciles them before running `tsc`, `node --test`, and the single full wave-barrier verification gate.
