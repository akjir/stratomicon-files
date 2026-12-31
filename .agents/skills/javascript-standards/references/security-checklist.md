# JavaScript Security Reference

Details for Section 3 of [SKILL.md](../SKILL.md).

## 1. DOM XSS & Dynamic Code (`P-NO-INNER-HTML`, `P-NO-DYNAMIC-CODE`)
- Forbid untrusted input to `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`,
  `document.writeln`, `iframe.srcdoc`, and `Range.createContextualFragment`.
- Build DOM via `document.createElement`, `textContent`, `replaceChildren`, validated `setAttribute`,
  and `classList`; forbid inline `on*` attributes (use `addEventListener`).
- Treat untrusted SVG as executable: never inject raw SVG; use trusted static templates or safe DOM
  nodes without `<script>` or `on*`.
- Forbid `eval()`, `new Function()`, and string `setTimeout()`/`setInterval()`; validate `JSON.parse()`
  schema/types/bounds; stay strict-CSP safe (no `unsafe-inline`/`unsafe-eval`).
- Guard against W3C CSP Level 3 `blob:` inheritance: `<iframe sandbox="allow-scripts">` loaded via
  `blob:` HTML inherits creator CSP alongside `<meta>` CSP, blocking inline bootstraps and `blob:`
  imports under strict host CSPs. Serve sandboxed loaders from a static custom-protocol/origin route
  with runtime-hashed CSP, exact origin+path allowlist (no query/fragment/userinfo), and
  nonce-authenticated `postMessage` (`event.origin === "null"` and `event.source === iframe.contentWindow`).

## 2. Prototype Pollution, Clobbering & URLs (`P-PROTO-SAFE`, `P-TRANSPORT-SECURITY`)
- Use `Map`, `Set`, or `Object.create(null)` for untrusted keys; on plain objects reject `__proto__`,
  `constructor`, `prototype` and guard reads with `Object.hasOwn` (no unguarded `for...in`).
- Defend DOM clobbering: avoid bare global DOM IDs; check `!(value instanceof Node)` and `typeof`.
- Validate `href`, `src`, `action`, `formAction`, `window.open`, and `location` via `new URL(input, base)`
  + allowlist (`https:`, `http:`, verified app schemes); reject `javascript:`, `vbscript:`, untrusted
  `data:`/`blob:`, userinfo (`user:pass@host`), and protocol-relative `//host`.
- Set `rel="noopener noreferrer"` on external `target="_blank"` links and `"noopener,noreferrer"` in
  `window.open`; verify exact `event.origin` (never send secrets to `"*"`) and validate `event.data`.

## 3. ReDoS, Randomness & Secrets (`P-BOUND-ALLOC`, `P-NO-REDOS`, `P-SECRET-HYGIENE`)
- Check `MAX_*` length/byte/cardinality bounds BEFORE regexes, parsers, or allocations; forbid nested
  quantifiers `(a+)+`, overlapping alternations `(a|a)+`, and unbounded greedy spans (prefer
  `indexOf`/`startsWith`/`slice`).
- Use `crypto.getRandomValues()`/`crypto.randomUUID()` over `Math.random()`. Never hardcode secrets,
  store secrets in `localStorage`/`sessionStorage`, expose secrets/raw stacks, or log `console.log`/
  `console.info` in prod UI.
