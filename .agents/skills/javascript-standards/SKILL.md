---
name: javascript-standards
description: >-
  Project-independent vanilla ES-module JS standards: security, batched DOM, GC/disposal, control
  flow, layout, testing. Activate for .js/.mjs work.
---

# JavaScript Engineering Standards

Load on demand:
- [references/security-checklist.md](references/security-checklist.md): untrusted DOM/SVG, JSON/URL,
  regex, `postMessage`, CSP, security audits.
- [references/performance-and-testing.md](references/performance-and-testing.md): DOM batching, GC,
  events, disposal, loops, errors, `M-*` tests.

## 1. Core & Hygiene
- `P-TDD-FIRST`: Red-Green-Refactor (failing test -> minimal code -> refactor, green).
- `P-LANG-RULES`: Factual English (ASD-STE100 80%), no emojis/filler; LF, EOF newline, no trailing
  space; `/** ... */` JSDoc and `//` (quirks only), forbid non-JSDoc `/* */`.
- `P-VERTICAL-CLARITY`, `P-FILE-SIZE`, `P-CLASS-COHESION`: Flat flow (`<= 3` indent guideline; 4th
  acceptable for cohesion); split `.js`/`.mjs` by responsibility only (never for line count); no
  `export * from`; range-read large files.
- `P-NO-ABBREV-VARS`, `P-FN-DOCS`: Never abbreviate vars (`i`, `j`, `x`, `y` ok); write JSDoc on
  public APIs, boundaries, sync invariants, and non-trivial logic (skip trivial internal helpers).
- `P-NO-DEAD-CODE`, `P-NO-IGNORE`, `P-ACYCLIC-DAG`: Delete orphans immediately; zero unused params /
  imports, commented code, or prod `eslint-disable`/`@ts-ignore`; `0` circular ES-module SCCs.

## 2. ES-Module Layout (`P-DIRECTIVES-ORDER`)
ES modules (strict mode, no global pollution), 4-space indent, 5-part order:
1. Module `/** ... */` JSDoc (below SPDX license header + blank line).
2. Sorted `import`s (built-in/external, blank line, relative `./`/`../` ASCII-sorted; named imports).
3. Sorted `UPPER_SNAKE_CASE` constants and hoisted static `Set`/`Map`/`RegExp`.
4. Sorted classes (`export` first): `#field` + constructor (fixed property order), getters/setters,
   public methods, private methods.
5. Sorted module functions (`export` first).

`const` default, `let` only when reassigned (no `var`, no implicit `undefined`); `===`/`!==`; do not
mutate caller inputs unless documented; `Object.freeze` static tables; `Map`/`Set` for dynamic keys.

## 3. Security
Full checklists in [references/security-checklist.md](references/security-checklist.md):
- `P-NO-INNER-HTML`, `P-NO-DYNAMIC-CODE`, `P-PROTO-SAFE`, `P-TRANSPORT-SECURITY`, `P-BOUND-ALLOC`,
  `P-NO-REDOS`, `P-SECRET-HYGIENE`: forbid HTML sinks (`innerHTML`/`outerHTML`/`insertAdjacentHTML`/
  `document.write`/`srcdoc`), inline `on*`, raw SVG, `eval`/`new Function`/string timers; guard
  prototype keys and DOM clobbering; validate URLs and `postMessage` origin; enforce `MAX_*` before
  regex/parse/alloc; use `crypto` randomness; zero secrets or prod `console.log`/`console.info`.

## 4. Performance, Disposal, Loops & Errors
Full details in [references/performance-and-testing.md](references/performance-and-testing.md):
- `P-BATCH-DOM`, `P-ZERO-ALLOC`, `P-MONOMORPHIC-SHAPES`, `P-NO-QUADRATIC`, `P-EVENT-PERF`,
  `P-LAZY-LISTS`, `P-DISPOSE-RESOURCES`: batch layout reads before writes, `DocumentFragment`/
  `replaceChildren`, monomorphic shapes, `Map`/`Set`, passive scroll/touch listeners, component
  `AbortController`, deterministic timer/observer/stream/ObjectURL disposal, `WeakMap` DOM metadata,
  post-`await` abort/disposed/epoch guards.
- `P-LOOP-COMPLEXITY`, `P-LOOP-MODULARITY`, `P-FLAT-CONTROL-FLOW`, `P-FLATTEN-BUILD`,
  `P-FUNCTIONAL-COMBINATORS`, `P-STRICT-TYPES`, `P-GLOBAL-ERROR-BOUNDARY`, `P-ERR-PRESERVE`:
  check `O(n * m)` on large datasets, early exits + flat `for..of`, no mutable globals,
  `Number.isFinite`/`isSafeInteger`/radix `10`, preserve `{ cause: error }`.

## 5. Testing (`P-TEST-MIRROR`, `M-*`)
- `M-EXHAUSTIVE-STATE-TESTS`, `M-FALLBACK-TESTS`, `M-EXTREME-BOUND-TESTS`,
  `M-XSS-PROTO-INJECT-TESTS`, `M-LIFECYCLE-ASYNC-TESTS`: deterministic parallel-safe mirrored tests
  with semantic assertions. Never pass DOM/mock nodes or cyclic/large graphs to `node:assert/strict`
  `equal`/`deepEqual` (project to primitives first to prevent off-heap `myersDiff` OOM crashes).
