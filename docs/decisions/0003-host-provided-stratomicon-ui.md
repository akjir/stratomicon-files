# ADR 0003: Move `stratomicon-ui` into Stratomicon Host (`context.ui`)

- **Status:** Accepted
- **Date:** 2026-12-19
- **Scope:** `stratomicon` (`frontend/stratomicon-ui/`) and `stratomicon-files` (`0.1.0`)

## Context

`stratomicon-files` incubated six plugin-agnostic vanilla ES-module UI controllers under `ui/kit/` (`dom_helpers.js`, `split_workspace.js`, `selection_engine.js`, `pointer_drag.js`, `overlay_service.js`, `shortcut_manager.js`) along with shared `.skit-*` CSS rules inside `ui/stratomicon-files.css` (see [ADR 0001](0001-desktop-explorer-and-host-boundaries.md)).

To share this UI kit cleanly across Stratomicon plugins (`stratomicon-files`, future plugins, and optionally Core plugins) without shipping duplicate copies inside each `.nomp` archive or introducing a frontend bundler or npm registry dependency, the UI kit needed a single canonical home in Stratomicon.

## Decisions

1. **Host-owned `stratomicon-ui` package in Stratomicon:**
   - Move the six vanilla ES modules plus a versioned entrypoint (`index.js`, `STRATOMICON_UI_VERSION = "1.0.0"`) and shared `.skit-*` stylesheet (`stratomicon-ui.css`, linked in `frontend/index.html` after `styles.css`) into `stratomicon/frontend/stratomicon-ui/`.
   - Generalize `split_workspace.js` (`tabIdPrefix`, `defaultTitle`, arbitrary `location.kind`) and `stratomicon-ui.css` (`--skit-font-family` defaulting to `var(--font-sans)`) so the package has zero `stratomicon-files` coupling.
   - Inject a deeply frozen `STRATOMICON_UI` namespace as `context.ui` across `ShellPluginContext` (`shell_plugins.js`), `NomPluginContext` (`nom_plugin_views.js`), and `PluginFileHostContext` (`file_views.js`), typed in `stratomicon/frontend/contracts.d.ts`.
   - Move all UI kit unit tests into `stratomicon/tests/frontend/stratomicon_ui.test.mjs` alongside host injection tests in `stratomicon/tests/frontend/host_api_extensions.test.mjs`.
2. **Consume `context.ui` directly in `stratomicon-files` and remove `ui/kit/`:**
   - Remove `ui/kit/` and `tests/kit_controllers.test.mjs` from `stratomicon-files`, and strip `.skit-*` CSS rules from `ui/stratomicon-files.css` (retaining only plugin-scoped `.sf-*` styles).
   - Validate `context.ui` at `activate(context)` startup (`requireStratomiconUi`) and thread `ui` / `ui.dom` explicitly through `state.ui` and pure view parameters with zero mutable module globals.
   - Mirror `StratomiconUi*` ambient types in `types/stratomicon-plugin.d.ts` and enforce zero `ui/kit/` entries in `tests/package_parity.test.mjs`.
3. **Test and CI resolution against Stratomicon directly:**
   - Resolve `STRATOMICON_UI` in `tests/helpers/stratomicon_ui.mjs` from `STRATOMICON_UI_PATH` (directory or `index.js` file) or the sibling `../stratomicon/frontend/stratomicon-ui/index.js` checkout, failing with an actionable message if absent.
   - Update `.github/workflows/ci.yml` to check out `akjir/stratomicon` alongside `stratomicon-files` and pass `STRATOMICON_UI_PATH` to `./scripts/verify.sh`.

## Consequences

- `stratomicon-files-0.1.0.nomp` shrinks from 25 to 19 files with zero vendored UI kit duplication and shares exact overlay, drag, selection, shortcut, and dual-pane tab behavior with Stratomicon.
- `stratomicon-files` requires a Stratomicon host providing `context.ui` (`stratomicon-ui` v`1.0.0`) and `stratomicon-ui.css` at runtime, and local/CI Node test runs resolve `stratomicon-ui` directly from `akjir/stratomicon`.

> [!NOTE]
> Under `STRAT-UIKIT 0.1.0-draft`, Stratomicon expanded `context.ui` from six to eight frozen namespaces (`components`, `dom`, `overlays`, `pointerDrag`, `selection`, `shortcuts`, `splitWorkspace`, `theme`), generalized `splitWorkspace` locations (`key`/`data`), plugin-owned `tab.state`, and `getHistoryState`/`setHistoryState`, renamed drag `sourcePaneId` to `sourceZone` with opt-in `enableCopyMode`, and standardized `overlays.choose` to `{ actionId, applyToAll }`. `stratomicon-files` validates all eight namespaces at startup and consumes `context.ui.components` and `context.ui.theme` across its views.
