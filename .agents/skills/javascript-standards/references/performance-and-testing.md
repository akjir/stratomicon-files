# JavaScript Performance, Disposal & Testing Reference

Details for Sections 4 and 5 of [SKILL.md](../SKILL.md).

## 1. DOM Batching, Shapes & GC (`P-BATCH-DOM`, `P-ZERO-ALLOC`, `P-MONOMORPHIC-SHAPES`, `P-NO-QUADRATIC`)
- Batch layout reads (`offsetWidth`, `clientWidth`, `getBoundingClientRect()`, `scrollTop`,
  `getComputedStyle()`) before DOM/style writes; never interleave in loops.
- Build multi-node subtrees in `DocumentFragment` or arrays passed once to `replaceChildren(...nodes)`
  or `append(fragment)`; prefer `classList` + CSS custom properties over repeated `.style.*`.
- Keep hot objects monomorphic (fixed property init order, `null`/defaults for optional fields);
  never `delete` hot properties (assign `null` or use `Map`).
- Avoid tight-loop/scroll/resize/`rAF` allocations; hoist static `Set`/`Map`/`RegExp`; use typed
  arrays for binary data; use `Map`/`Set` instead of `Array.includes()`/`find()` in loops.
- Memoize per-`Document` DOM capability probes (e.g. offscreen `<canvas>`) in `WeakMap<Document, boolean>`.

## 2. Events, Lists & Disposal (`P-EVENT-PERF`, `P-LAZY-LISTS`, `P-DISPOSE-RESOURCES`)
- Delegate list events via ancestor listener + `event.target.closest(...)`; pass `{ passive: true }`
  on `scroll`/`wheel`/`touchstart`/`touchmove` when not calling `preventDefault()`.
- Throttle/debounce `input`/`resize`/`scroll`/`pointermove`; chunk `> 50ms` tasks (`rAF` or
  `scheduler.yield()` / `setTimeout(..., 0)`); virtualize or paginate large lists.
- Bind listeners to a component `AbortController` (`{ signal }`); clear timers, observers
  (`MutationObserver`/`ResizeObserver`/`IntersectionObserver`), streams, and unlisteners on teardown;
  call `URL.revokeObjectURL(url)` on load or teardown.
- Store DOM metadata in `WeakMap`/`WeakSet` (never custom DOM props or retained detached nodes);
  guard post-`await` writes against disposed views, `signal.aborted`, or stale epochs.
- Compose caller `requestSignal` with `lifecycleSignal` (`AbortSignal.any` or linked `AbortController`
  cleaned up in `finally`), revoking any allocated `blob:` URLs before throwing on post-`await` abort.
- Gate `visibilitychange` media/thumbnail restoration on document ownership, `isConnected`, and
  visible non-hidden/non-inert containers, separating viewport eviction from memory trims.
- **Scroll preservation:** Wrap scrollable DOM replacements in `context.ui.dom.preserveScrollPosition`
  or `replaceChildrenSafe` (which locks descendant `minHeight` and restores scrolled ancestors in
  `finally`); for async mounts, lock `container.style.minHeight`, suppress scroll listeners during
  swap, await mount before restoring `scrollTop`, and clear both in success/error/dispose paths.
  Focus inline/replaced controls via `element.focus({ preventScroll: true })` (fallback in
  `try/catch`) and nudge scroll via `getBoundingClientRect()` only when outside visible bounds.
- **Detach-safe inline editors:** Prefer synchronous in-place updates under a re-render guard
  ignoring detach `focusout`, cancel blur timers before re-render, guard blur with
  `root?.isConnected === false`, and fall back focus when deleting the last row.
- **Scroll-safe `O(1)`/`O(delta)` lists & trees:**
  - Pair cached view models with a `WeakMap` DOM cache updating active/selected rows in place without
    `replaceChildren`, using one `sync*ActiveRow(s)` function as the sole writer.
  - Patch single-node toggles in place, clone one SVG template per rebuild, and preserve
    `scrollContainer.scrollTop` across genuine structural `replaceChildren` rebuilds (resetting to `0`
    only on filter query changes).

## 3. Pragmatic Boundary
Never sacrifice `P-VERTICAL-CLARITY` or security (`P-NO-INNER-HTML`, `P-PROTO-SAFE`) for
micro-obfuscation; prioritize XSS/prototype pollution, layout thrashing, `O(N^2)` scans, and leaks.

## 4. Loops, Control Flow, Typing & Errors
Covers `P-LOOP-COMPLEXITY`, `P-LOOP-MODULARITY`, `P-FLAT-CONTROL-FLOW`, `P-FLATTEN-BUILD`,
`P-FUNCTIONAL-COMBINATORS`, `P-STRICT-TYPES`, `P-GLOBAL-ERROR-BOUNDARY`, `P-ERR-PRESERVE`:
- Permit nested loops when bounded or clearer than artificial extraction; audit `O(n * m)` on large
  datasets (`Map`/`Set` on hot paths). Guideline `<= 3` indent (4th acceptable for cohesion), `> 25`L
  loop review cue, `> 40`L cohesive dispatchers ok. Prefer early exits and flat `for..of`.
- No mutable module globals; guard nullish values (`??`, `?.`, `typeof`, `Array.isArray`); validate
  numbers (`timestamp`, `size`, `offset`, `limit`, `index`, coords) via `Number.isFinite()` (+
  `Number.isSafeInteger()` for ints) and radix `10` in `Number.parseInt`.
- Use `"prop" in options` (not `??`) when `null` clears a value; separate save generation from
  background config-event refresh generation so self-echoes never wedge `busy` controls.
- For `.toLowerCase()` case-insensitive scanning/replacement, guard multi-code-unit UTF-16 expansions
  (e.g. `İ` -> `i\u0307`) by mapping lowercased offsets back to original UTF-16 indices before slicing.
- No empty `catch {}`; handle, wrap with `{ cause: error }`, or propagate. Await or `.catch()` every
  `Promise` (`AbortError` = expected cancel); isolate error boundaries without exposing raw stacks.

## 5. Testing (`P-TEST-MIRROR`, `M-*`)
- Mirror prod modules (no line caps); deterministic parallel-safe tests with injected clocks, DOM
  adapters, `AbortController`, and mocks (no `Date.now()` flakiness or shared globals).
- In custom event dispatch shims, copy non-enumerable `Event`/`CustomEvent` prototype properties
  (`type`, `bubbles`, `cancelable`, `detail`); `{ ...rawEvent }` drops prototype getters.
- Catch scroll-jump regressions in Node DOM tests by wrapping `container.replaceChildren` to count
  calls and reset `scrollContainer.scrollTop = 0`, asserting zero calls on selection/toggle updates.
- **Safe `node:assert/strict` (OOM Guard):** Never pass DOM/mock nodes, `MockDocument`, harnesses, or
  cyclic/large graphs to `assert.equal`, `strictEqual`, `deepEqual`, or `deepStrictEqual`. On failure,
  `AssertionError` runs `myersDiff` (`customInspect: false`), allocating synchronous `O(L^2)` off-heap
  `Int32Array` memory (bypassing V8 heap limits and `--test-timeout`). Project to primitives first:
  `assert.ok(!el, "...")`, `assert.equal(el === null, true, "...")`, `assert.ok(el === expected, "...")`.
- If `node --test` stalls and exits `Interrupted while running` with pending promise resolution,
  triage for worker OOM or assertion diff hangs rather than assuming a benign timer leak.
- Keep tests fast: `flushMicrotasks()` strictly via `Promise.resolve()`, `waitForCondition` from
  `tests/helpers/mock_dom.mjs` + tight debounce options over sleeps, split `> 3,000`L suites by domain.
- `M-EXHAUSTIVE-STATE-TESTS` & `M-FALLBACK-TESTS`: every state transition, error branch, default arm.
- `M-EXTREME-BOUND-TESTS`: `0`, negatives, `NaN`, `Infinity`, `MAX_SAFE_INTEGER`, empty/max bounds.
- `M-XSS-PROTO-INJECT-TESTS`: `<img src=x onerror=...>`, `<svg onload=...>`, `javascript:alert(1)`,
  `//evil.example`, `__proto__`/`constructor`/`prototype`, ReDoS inputs inert or rejected.
- `M-LIFECYCLE-ASYNC-TESTS`: post-`dispose()`/`abort()` `await`s, stale epochs, full teardown.
