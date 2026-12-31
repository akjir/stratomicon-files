// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MAX_BATCH_RENAME_ENTRIES } from "../ui/domain/file_browser_constants.js";
import { createInitialExplorerState } from "../ui/domain/file_browser_state.js";
import {
    computeBatchRenamePlan,
    createBatchRenameUndoAction,
    executeBatchRenameSteps,
} from "../ui/ops/file_browser_batch_rename.js";
import {
    BATCH_RENAME_MODES,
    createDefaultBatchRenameSpec,
    MAX_SPEC_TEXT_CHARS,
} from "../ui/ops/file_browser_batch_rename_plan.js";
import { openBatchRenameModal } from "../ui/views/file_browser_batch_rename_modal.js";
import { createMockPluginContext, MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function makeEntry(overrides = {}) {
    const name = overrides.name ?? "file.txt";
    const parent = overrides.parent ?? "/home/stefan/docs";
    const mode = overrides.mode ?? "system";
    const path =
        overrides.path ??
        (mode === "vault" ? (parent ? `${parent}/${name}` : name) : `${parent}/${name}`);
    const dotIndex = name.lastIndexOf(".");
    const extension =
        !overrides.isDir && dotIndex > 0 && dotIndex < name.length - 1 ? name.slice(dotIndex + 1).toLowerCase() : "";
    return {
        childCount: null,
        createdAtMs: null,
        documentId: null,
        extension,
        isDir: false,
        isExecutable: false,
        isHidden: name.startsWith("."),
        isNom: extension === "nom",
        isReadonly: false,
        isSymlink: false,
        mimeType: overrides.isDir ? "inode/directory" : "text/plain",
        modifiedAtMs: 1_700_000_000_000,
        name,
        originalPath: null,
        path,
        permissionsText: null,
        sizeBytes: overrides.isDir ? 0 : 64,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}

function createInMemoryRenameAdapter(initialEntries, mode = "system") {
    /** @type {Map<string, import("../ui/adapters/fs_adapter.js").ExplorerEntry>} */
    const entriesByPath = new Map();
    const calls = [];
    const caseInsensitive = mode === "vault";
    const keyOf = (path) => (caseInsensitive ? path.toLowerCase() : path);
    const parentOf = (path) => {
        if (mode === "vault") {
            const idx = path.lastIndexOf("/");
            return idx >= 0 ? path.slice(0, idx) : "";
        }
        const idx = path.lastIndexOf("/");
        return idx <= 0 ? "/" : path.slice(0, idx);
    };
    const join = (parent, name) => {
        if (mode === "vault") {
            return parent ? `${parent}/${name}` : name;
        }
        return parent === "/" ? `/${name}` : `${parent}/${name}`;
    };

    for (const entry of initialEntries) {
        entriesByPath.set(keyOf(entry.path), { ...entry });
    }

    return {
        calls,
        entriesByPath,
        getNamesInDir(dirPath) {
            const result = [];
            for (const entry of entriesByPath.values()) {
                if (parentOf(entry.path) === dirPath) {
                    result.push(entry.name);
                }
            }
            return result.sort();
        },
        getPaths() {
            return [...entriesByPath.values()].map((entry) => entry.path).sort();
        },
        async listDirectory(dirPath) {
            const entries = [];
            for (const entry of entriesByPath.values()) {
                if (parentOf(entry.path) === dirPath) {
                    entries.push({ ...entry });
                }
            }
            return { entries, parentPath: null, path: dirPath, truncated: false };
        },
        async renameEntry(entry, newName) {
            calls.push({ fromName: entry.name, fromPath: entry.path, toName: newName });
            const sourceKey = keyOf(entry.path);
            const stored = entriesByPath.get(sourceKey);
            if (!stored) {
                throw new Error(`Missing source: ${entry.path}`);
            }
            const parent = parentOf(stored.path);
            const targetPath = join(parent, newName);
            const targetKey = keyOf(targetPath);
            if (targetKey !== sourceKey && entriesByPath.has(targetKey)) {
                throw new Error(`Conflict: ${targetPath}`);
            }
            entriesByPath.delete(sourceKey);
            const updated = { ...stored, name: newName, path: targetPath };
            entriesByPath.set(targetKey, updated);
            if (stored.isDir) {
                const oldPrefix = `${stored.path}/`;
                const newPrefix = `${targetPath}/`;
                const toMove = [];
                for (const [key, item] of entriesByPath.entries()) {
                    if (item.path.startsWith(oldPrefix)) {
                        toMove.push([key, item]);
                    }
                }
                for (const [oldKey, item] of toMove) {
                    entriesByPath.delete(oldKey);
                    const nextChildPath = `${newPrefix}${item.path.slice(oldPrefix.length)}`;
                    entriesByPath.set(keyOf(nextChildPath), { ...item, path: nextChildPath });
                }
            }
            return updated;
        },
    };
}

test("computeBatchRenamePlan supports Pattern mode tokens, numbering, case transforms, folders, and dotfiles", () => {
    const entries = [
        makeEntry({ name: "alpha.jpg", parent: "/home/stefan/trip" }),
        makeEntry({ name: "beta_{n}.png", parent: "/home/stefan/trip" }),
        makeEntry({ isDir: true, name: "v1.2", parent: "/home/stefan/trip" }),
        makeEntry({ name: ".gitignore", parent: "/home/stefan/trip" }),
    ];

    const plan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            caseTransform: "upper",
            digits: 3,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "{parent}_{n}_{name}",
            start: 10,
            step: 5,
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );

    assert.equal(plan.canExecute, true);
    assert.equal(plan.changedCount, 4);
    assert.equal(plan.errorCount, 0);
    // Single-pass token replacement must NOT expand literal "{n}" inside beta_{n}.png!
    assert.deepEqual(
        plan.items.map((item) => item.newName),
        ["TRIP_010_ALPHA.jpg", "TRIP_015_BETA_{N}.png", "TRIP_020_V1.2", "TRIP_025_.GITIGNORE"]
    );

    // Turning keepExtension off or using explicit {ext} lets users rewrite extensions cleanly.
    const extPlan = computeBatchRenamePlan(
        [entries[0], entries[1]],
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: false,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "photo-{n}.webp",
            start: 1,
            step: 1,
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(extPlan.canExecute, true);
    assert.deepEqual(
        extPlan.items.map((item) => item.newName),
        ["photo-01.webp", "photo-02.webp"]
    );

    // Explicit {ext} inside pattern must not append duplicate extension when keepExtension is true.
    const explicitExtPlan = computeBatchRenamePlan(
        [entries[0], entries[1]],
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "{name}-{n}.{ext}",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(explicitExtPlan.canExecute, true);
    assert.deepEqual(
        explicitExtPlan.items.map((item) => item.newName),
        ["alpha-01.jpg", "beta_{n}-02.png"]
    );
});

test("computeBatchRenamePlan supports Prefix/Suffix numbering and literal ReDoS-safe Find & replace", () => {
    const entries = [
        makeEntry({ name: "IMG_(1).jpg" }),
        makeEntry({ name: "img_(1)_copy.jpg" }),
        makeEntry({ isDir: true, name: "IMG_(1)" }),
    ];

    const affixPlan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.AFFIX,
            numberPlacement: "prefix",
            numberSeparator: "_",
            prefix: "trip-",
            start: 1,
            step: 1,
            suffix: "-final",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(affixPlan.canExecute, true);
    assert.deepEqual(
        affixPlan.items.map((item) => item.newName),
        ["01_trip-IMG_(1)-final.jpg", "02_trip-img_(1)_copy-final.jpg", "03_trip-IMG_(1)-final"]
    );

    // Regex metacharacters in findText must be treated literally (zero ReDoS / zero regex error).
    const replaceInsensitive = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            findText: "img_(1)",
            keepExtension: true,
            matchCase: false,
            mode: BATCH_RENAME_MODES.REPLACE,
            replaceAll: true,
            replaceText: "vacation",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(replaceInsensitive.canExecute, true);
    assert.deepEqual(
        replaceInsensitive.items.map((item) => item.newName),
        ["vacation.jpg", "vacation_copy.jpg", "vacation"]
    );

    // Case-sensitive and single-occurrence replacement.
    const replaceOnce = computeBatchRenamePlan(
        [makeEntry({ name: "foo-foo.txt" }), makeEntry({ name: "FOO-foo.txt" })],
        {
            ...createDefaultBatchRenameSpec(),
            findText: "foo",
            keepExtension: true,
            matchCase: true,
            mode: BATCH_RENAME_MODES.REPLACE,
            replaceAll: false,
            replaceText: "bar",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(replaceOnce.canExecute, true);
    assert.deepEqual(
        replaceOnce.items.map((item) => item.newName),
        ["bar-foo.txt", "FOO-bar.txt"]
    );
});

test("computeBatchRenamePlan rejects unsafe path segments, BiDi, Windows devices, UTF-8 overflow, and Vault .nom conversions", () => {
    const sysEntries = [makeEntry({ name: "a.txt" }), makeEntry({ name: "b.txt" })];

    for (const badPattern of ["../escape-{n}", "sub/name-{n}", "CON", "bad\u202E-{n}", "bad\x00-{n}", "trailing. ", ""]) {
        const plan = computeBatchRenamePlan(
            sysEntries,
            {
                ...createDefaultBatchRenameSpec(),
                keepExtension: false,
                mode: BATCH_RENAME_MODES.PATTERN,
                pattern: badPattern,
            },
            { caseInsensitive: false, mode: "system", separator: "/" }
        );
        assert.equal(plan.canExecute, false, `must reject unsafe pattern ${JSON.stringify(badPattern)}`);
        assert.ok(plan.errorCount > 0);
        assert.equal(plan.steps.length, 0);
    }

    // >255 UTF-8 byte segment rejection.
    const longPattern = `${"a".repeat(252)}-{n}`;
    const longPlan = computeBatchRenamePlan(
        sysEntries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: longPattern,
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(longPlan.canExecute, false);
    assert.equal(longPlan.errorCount, 2);

    // Vault mode: reject .nom <-> non-.nom extension conversion and >256-byte full path.
    const vaultEntries = [
        makeEntry({ mode: "vault", name: "note.nom", parent: "docs" }),
        makeEntry({ mode: "vault", name: "readme.md", parent: "docs" }),
    ];
    const nomMismatchPlan = computeBatchRenamePlan(
        vaultEntries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: false,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "renamed-{n}.txt",
        },
        { caseInsensitive: true, mode: "vault", separator: "/" }
    );
    assert.equal(nomMismatchPlan.canExecute, false);
    assert.equal(nomMismatchPlan.items[0].status, "error");
    assert.match(nomMismatchPlan.items[0].error ?? "", /\.nom/);
    assert.equal(nomMismatchPlan.items[1].status, "changed");

    const deepParent = `a/${"segment/".repeat(25)}leaf`;
    const deepVaultPlan = computeBatchRenamePlan(
        [
            makeEntry({ mode: "vault", name: "one.txt", parent: deepParent }),
            makeEntry({ mode: "vault", name: "two.txt", parent: deepParent }),
        ],
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.AFFIX,
            prefix: "x".repeat(60),
        },
        { caseInsensitive: true, mode: "vault", separator: "/" }
    );
    assert.equal(deepVaultPlan.canExecute, false);
    assert.equal(deepVaultPlan.errorCount, 2);
});

test("computeBatchRenamePlan detects duplicate batch targets and unselected sibling collisions across case modes", () => {
    const entries = [makeEntry({ name: "a.txt" }), makeEntry({ name: "b.txt" })];

    // Duplicate target inside batch.
    const dupPlan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "same",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(dupPlan.canExecute, false);
    assert.equal(dupPlan.errorCount, 2);

    // Case-insensitive collision with unselected existing sibling.
    const existingByParent = new Map([["/home/stefan/docs", new Set(["Taken-01.txt"])]]);
    const winConflictPlan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "taken-{n}",
            start: 1,
        },
        { caseInsensitive: true, existingSiblingsByParent: existingByParent, mode: "system", separator: "/" }
    );
    assert.equal(winConflictPlan.canExecute, false);
    assert.equal(winConflictPlan.items[0].status, "error");
    assert.equal(winConflictPlan.items[1].status, "changed");

    // On case-sensitive Linux, "taken-01.txt" does NOT collide with "Taken-01.txt".
    const linuxOkPlan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "taken-{n}",
            start: 1,
        },
        { caseInsensitive: false, existingSiblingsByParent: existingByParent, mode: "system", separator: "/" }
    );
    assert.equal(linuxOkPlan.canExecute, true);
    assert.equal(linuxOkPlan.errorCount, 0);

    // All unchanged items produce canExecute === false without errors.
    const noopPlan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "{name}",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(noopPlan.canExecute, false);
    assert.equal(noopPlan.errorCount, 0);
    assert.equal(noopPlan.unchangedCount, 2);
});

test("scheduler handles chains without temp hops, cycles with temp hops, case-only renames, nested parent+child, and Undo/Redo", async () => {
    // 1. Overlapping chain: photo-01 -> photo-02, photo-02 -> photo-03, photo-03 -> photo-04.
    const chainEntries = [
        makeEntry({ name: "photo-01.jpg", parent: "/home/stefan/photos" }),
        makeEntry({ name: "photo-02.jpg", parent: "/home/stefan/photos" }),
        makeEntry({ name: "photo-03.jpg", parent: "/home/stefan/photos" }),
    ];
    const chainAdapter = createInMemoryRenameAdapter(chainEntries, "system");
    const chainPlan = computeBatchRenamePlan(
        chainEntries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "photo-{n}",
            start: 2,
            step: 1,
        },
        {
            caseInsensitive: false,
            existingSiblingsByParent: new Map([["/home/stefan/photos", new Set(chainEntries.map((e) => e.name))]]),
            mode: "system",
            separator: "/",
        }
    );
    assert.equal(chainPlan.canExecute, true);
    assert.equal(chainPlan.steps.length, 3, "pure chain needs zero temporary hops");
    assert.equal(chainPlan.steps.some((step) => step.isTempHop), false);

    const chainRun = await executeBatchRenameSteps(chainAdapter, chainPlan.steps);
    assert.equal(chainRun.ok, true);
    assert.deepEqual(chainAdapter.getNamesInDir("/home/stefan/photos"), ["photo-02.jpg", "photo-03.jpg", "photo-04.jpg"]);

    const chainUndo = createBatchRenameUndoAction(chainAdapter, chainRun.completedSteps, chainPlan.changedCount);
    await chainUndo.undo();
    assert.deepEqual(chainAdapter.getNamesInDir("/home/stefan/photos"), ["photo-01.jpg", "photo-02.jpg", "photo-03.jpg"]);
    await chainUndo.redo();
    assert.deepEqual(chainAdapter.getNamesInDir("/home/stefan/photos"), ["photo-02.jpg", "photo-03.jpg", "photo-04.jpg"]);

    // 2. Cycle / swap in Vault mode (.nom parity preserved on temp hop!): item-02.nom -> item-01.nom, item-01.nom -> item-02.nom.
    const cycleEntries = [
        makeEntry({ mode: "vault", name: "item-02.nom", parent: "notes" }),
        makeEntry({ mode: "vault", name: "item-01.nom", parent: "notes" }),
    ];
    const cycleAdapter = createInMemoryRenameAdapter(cycleEntries, "vault");
    const cyclePlan = computeBatchRenamePlan(
        cycleEntries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "item-{n}",
            start: 1,
            step: 1,
        },
        {
            caseInsensitive: true,
            existingSiblingsByParent: new Map([["notes", new Set(["item-01.nom", "item-02.nom"])]]),
            mode: "vault",
            separator: "/",
            tempTokenGenerator: () => "deadbeef",
        }
    );
    assert.equal(cyclePlan.canExecute, true);
    assert.equal(cyclePlan.steps.length, 3, "2-cycle requires 1 temp hop + 2 final moves");
    assert.equal(cyclePlan.steps[0].isTempHop, true);
    assert.equal(cyclePlan.steps[0].toName.endsWith(".nom"), true, "Vault .nom cycle temp hop must preserve .nom");

    const cycleRun = await executeBatchRenameSteps(cycleAdapter, cyclePlan.steps);
    assert.equal(cycleRun.ok, true);
    assert.deepEqual(cycleAdapter.getNamesInDir("notes"), ["item-01.nom", "item-02.nom"]);
    // Verify swap happened (first call moved item-02.nom to temp, then item-01 -> item-02, then temp -> item-01).
    assert.equal(cycleAdapter.calls[1].fromName, "item-01.nom");
    assert.equal(cycleAdapter.calls[1].toName, "item-02.nom");
    assert.equal(cycleAdapter.calls[2].toName, "item-01.nom");

    const cycleUndo = createBatchRenameUndoAction(cycleAdapter, cycleRun.completedSteps, cyclePlan.changedCount);
    await cycleUndo.undo();
    assert.deepEqual(cycleAdapter.getNamesInDir("notes"), ["item-01.nom", "item-02.nom"]);
    await cycleUndo.redo();
    assert.deepEqual(cycleAdapter.getNamesInDir("notes"), ["item-01.nom", "item-02.nom"]);

    // 3. Nested parent folder + child entry selected together: deepest child renames BEFORE ancestor folder,
    // and Undo restores ancestor folder BEFORE child!
    const nestedEntries = [
        makeEntry({ isDir: true, name: "sub", parent: "/home/stefan/root" }),
        makeEntry({ name: "doc.txt", parent: "/home/stefan/root/sub" }),
    ];
    const nestedAdapter = createInMemoryRenameAdapter(nestedEntries, "system");
    const nestedPlan = computeBatchRenamePlan(
        nestedEntries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.AFFIX,
            prefix: "new-",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(nestedPlan.canExecute, true);
    assert.equal(nestedPlan.steps[0].fromPath, "/home/stefan/root/sub/doc.txt");
    assert.equal(nestedPlan.steps[1].fromPath, "/home/stefan/root/sub");

    const nestedRun = await executeBatchRenameSteps(nestedAdapter, nestedPlan.steps);
    assert.equal(nestedRun.ok, true);
    assert.deepEqual(nestedAdapter.getPaths(), ["/home/stefan/root/new-sub", "/home/stefan/root/new-sub/new-doc.txt"]);

    const nestedUndo = createBatchRenameUndoAction(nestedAdapter, nestedRun.completedSteps, nestedPlan.changedCount);
    await nestedUndo.undo();
    assert.deepEqual(nestedAdapter.getPaths(), ["/home/stefan/root/sub", "/home/stefan/root/sub/doc.txt"]);
    await nestedUndo.redo();
    assert.deepEqual(nestedAdapter.getPaths(), ["/home/stefan/root/new-sub", "/home/stefan/root/new-sub/new-doc.txt"]);
});

test("executeBatchRenameSteps rolls back completed steps in reverse order on mid-batch failure", async () => {
    const entries = [
        makeEntry({ name: "a.txt", parent: "/home/stefan/work" }),
        makeEntry({ name: "b.txt", parent: "/home/stefan/work" }),
        makeEntry({ name: "c.txt", parent: "/home/stefan/work" }),
    ];
    const baseAdapter = createInMemoryRenameAdapter(entries, "system");
    let renameCount = 0;
    const flakyAdapter = {
        ...baseAdapter,
        async renameEntry(entry, newName) {
            renameCount += 1;
            if (renameCount === 3) {
                throw new Error("Permission denied on third file");
            }
            return baseAdapter.renameEntry(entry, newName);
        },
    };
    const plan = computeBatchRenamePlan(
        entries,
        {
            ...createDefaultBatchRenameSpec(),
            keepExtension: true,
            mode: BATCH_RENAME_MODES.AFFIX,
            prefix: "done-",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    const result = await executeBatchRenameSteps(flakyAdapter, plan.steps);
    assert.equal(result.ok, false);
    assert.equal(result.rolledBackCount, 2);
    assert.equal(result.rollbackFailedCount, 0);
    assert.deepEqual(baseAdapter.getNamesInDir("/home/stefan/work"), ["a.txt", "b.txt", "c.txt"]);
});

test("openBatchRenameModal renders safe-DOM preview, probes hidden siblings, handles Enter/Escape, and caps preview rows", async (t) => {
    const documentObject = new MockDocument();
    const lifecycleController = new AbortController();
    const overlays = STRATOMICON_UI.overlays.createOverlayService({ documentObject });
    t.after(() => {
        overlays.dispose();
        lifecycleController.abort();
    });

    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = {
        ...state.capabilities,
        canWrite: true,
        homeLabel: "~",
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
    };

    const entries = [
        makeEntry({ name: "alpha.txt", parent: "/home/stefan/docs" }),
        makeEntry({ name: "notes.txt", parent: "/home/stefan/docs" }),
    ];
    let resolveListing = null;
    const adapter = {
        async listDirectory() {
            return new Promise((resolve) => {
                resolveListing = resolve;
            });
        },
    };

    const modalPromise = openBatchRenameModal({
        adapter,
        documentObject,
        entries,
        lifecycleSignal: lifecycleController.signal,
        overlays,
        state,
    });

    // While sibling probe is pending, submit button must stay disabled.
    const submitBtn = documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.ok(submitBtn !== null, "submit button must mount inside custom modal");
    assert.equal(submitBtn.disabled, true, "submit must wait for sibling probe");

    // Resolve sibling listing containing an unselected file "conflict-01.txt".
    resolveListing({
        entries: [...entries, makeEntry({ name: "conflict-01.txt", parent: "/home/stefan/docs" })],
        parentPath: "/home/stefan",
        path: "/home/stefan/docs",
        truncated: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(submitBtn.disabled, false, "default valid pattern must enable submit after sibling probe");

    // Entering a colliding pattern disables submit and shows error status.
    const patternInput = documentObject.body.querySelector("[data-sf-batch-pattern]");
    assert.ok(patternInput !== null);
    patternInput.value = "conflict-{n}";
    patternInput.dispatchEvent({ type: "input" });
    assert.equal(submitBtn.disabled, true, "collision with probed sibling must disable submit");

    // Switching to Prefix / suffix tab and applying prefix enables submit and submits on Enter.
    const affixTab = documentObject.body.querySelector('[data-tab-id="affix"]');
    assert.ok(affixTab !== null);
    affixTab.click();
    const prefixInput = documentObject.body.querySelector("[data-sf-batch-prefix]");
    assert.ok(prefixInput !== null);
    prefixInput.value = "batch-";
    prefixInput.dispatchEvent({ type: "input" });
    assert.equal(submitBtn.disabled, false);

    prefixInput.dispatchEvent({ key: "Enter", type: "keydown" });
    const confirmedPlan = await modalPromise;
    assert.ok(confirmedPlan !== null);
    assert.equal(confirmedPlan.changedCount, 2);
    assert.deepEqual(
        confirmedPlan.items.map((item) => item.newName),
        ["batch-alpha.txt", "batch-notes.txt"]
    );
    assert.equal(overlays.isModalOpen(), false, "modal must close after confirm");

    // XSS payload entry stays textContent-inert (zero injected <img>) and unsafe "<"/">" target is blocked until sanitized.
    const xssEntries = [
        makeEntry({ name: "<img onerror=alert(1)>.txt", parent: "/home/stefan/docs" }),
        makeEntry({ name: "plain.txt", parent: "/home/stefan/docs" }),
    ];
    const xssPromise = openBatchRenameModal({
        adapter: {
            async listDirectory() {
                return { entries: xssEntries, parentPath: "/home/stefan", path: "/home/stefan/docs", truncated: false };
            },
        },
        documentObject,
        entries: xssEntries,
        lifecycleSignal: lifecycleController.signal,
        overlays,
        state,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(documentObject.body.querySelector("img") === null, true, "XSS filename must stay textContent-inert");
    const xssSubmit = documentObject.body.querySelector("[data-sf-batch-submit]");
    assert.equal(xssSubmit?.disabled, true, "unsafe < and > characters in output name must block submit");
    const xssPattern = documentObject.body.querySelector("[data-sf-batch-pattern]");
    assert.ok(xssPattern !== null);
    xssPattern.value = "clean-{n}";
    xssPattern.dispatchEvent({ type: "input" });
    assert.equal(xssSubmit?.disabled, false, "sanitized pattern must re-enable submit");
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(await xssPromise, null);

    // Escape cancels cleanly and returns null.
    const largeEntries = Array.from({ length: 140 }, (_, index) =>
        makeEntry({ name: `file-${index + 1}.txt`, parent: "/home/stefan/docs" })
    );
    const cancelPromise = openBatchRenameModal({
        adapter: {
            async listDirectory() {
                return { entries: largeEntries, parentPath: "/home/stefan", path: "/home/stefan/docs", truncated: false };
            },
        },
        documentObject,
        entries: largeEntries,
        lifecycleSignal: lifecycleController.signal,
        overlays,
        state,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const renderedRows = documentObject.body.querySelectorAll("[data-sf-batch-preview-row]");
    assert.equal(renderedRows.length, 100, "preview list must cap DOM rows at 100 for responsiveness");
    const moreNotice = documentObject.body.querySelector("[data-sf-batch-preview-more]");
    assert.ok(moreNotice !== null && moreNotice.textContent.includes("140"));

    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    const cancelledPlan = await cancelPromise;
    assert.equal(cancelledPlan, null);
    assert.equal(MAX_BATCH_RENAME_ENTRIES, 2000);
});

test("audit hardening: bounds spec text/entry count, rejects roots/duplicates/oversized system paths, handles Turkish Unicode case folding, and warns on truncated sibling probe", async (t) => {
    const sample = [makeEntry({ name: "a.txt" }), makeEntry({ name: "b.txt" })];

    // 1. Over-sized spec text rejected upfront before iterating entries.
    const hugeSpecPlan = computeBatchRenamePlan(
        sample,
        { ...createDefaultBatchRenameSpec(), mode: BATCH_RENAME_MODES.AFFIX, prefix: "x".repeat(MAX_SPEC_TEXT_CHARS + 1) },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(hugeSpecPlan.canExecute, false);
    assert.equal(hugeSpecPlan.items.length, 0);
    assert.match(hugeSpecPlan.summaryError ?? "", /512/);

    // 2. Over-sized entry batch rejected directly in planner.
    const tooManyEntries = Array.from({ length: MAX_BATCH_RENAME_ENTRIES + 1 }, (_, index) =>
        makeEntry({ name: `item-${index}.txt` })
    );
    const overLimitPlan = computeBatchRenamePlan(tooManyEntries, createDefaultBatchRenameSpec(), { mode: "system" });
    assert.equal(overLimitPlan.canExecute, false);
    assert.equal(overLimitPlan.items.length, 0);

    // 3. Root directories, trashed entries, duplicate sources, and >4096-byte system paths rejected.
    const rootPlan = computeBatchRenamePlan(
        [makeEntry({ isDir: true, name: "/", path: "/" }), makeEntry({ name: "a.txt" })],
        { ...createDefaultBatchRenameSpec(), mode: BATCH_RENAME_MODES.AFFIX, prefix: "p-" },
        { mode: "system", separator: "/" }
    );
    assert.equal(rootPlan.canExecute, false);
    assert.match(rootPlan.items[0].error ?? "", /root/i);

    const trashedPlan = computeBatchRenamePlan(
        [makeEntry({ name: "a.txt", trashId: "trash-1" }), makeEntry({ name: "b.txt" })],
        { ...createDefaultBatchRenameSpec(), mode: BATCH_RENAME_MODES.AFFIX, prefix: "p-" },
        { mode: "system", separator: "/" }
    );
    assert.equal(trashedPlan.canExecute, false);
    assert.match(trashedPlan.items[0].error ?? "", /Trash/);

    const duplicateSourcePlan = computeBatchRenamePlan(
        [makeEntry({ name: "a.txt", path: "/home/stefan/docs/a.txt" }), makeEntry({ name: "a.txt", path: "/home/stefan/docs/a.txt" })],
        createDefaultBatchRenameSpec(),
        { mode: "system", separator: "/" }
    );
    assert.equal(duplicateSourcePlan.canExecute, false);
    assert.match(duplicateSourcePlan.items[1].error ?? "", /Duplicate/);

    const deepSysParent = `/${"dir0123456789/".repeat(288)}leaf`;
    const deepSysPlan = computeBatchRenamePlan(
        [makeEntry({ name: "a.txt", parent: deepSysParent }), makeEntry({ name: "b.txt", parent: deepSysParent })],
        { ...createDefaultBatchRenameSpec(), mode: BATCH_RENAME_MODES.AFFIX, prefix: "p".repeat(120) },
        { mode: "system", separator: "/" }
    );
    assert.equal(deepSysPlan.canExecute, false);
    assert.match(deepSysPlan.items[0].error ?? "", /system path length/i);

    // 4. Unicode case-insensitive literal replacement handles multi-code-unit lowercasing ("İ" -> "i\u0307") without index drift.
    const unicodePlan = computeBatchRenamePlan(
        [makeEntry({ name: "\u0130stanbul-notes.txt" }), makeEntry({ name: "other-notes.txt" })],
        {
            ...createDefaultBatchRenameSpec(),
            findText: "NOTES",
            keepExtension: true,
            matchCase: false,
            mode: BATCH_RENAME_MODES.REPLACE,
            replaceAll: true,
            replaceText: "guide",
        },
        { mode: "system", separator: "/" }
    );
    assert.equal(unicodePlan.canExecute, true);
    assert.deepEqual(
        unicodePlan.items.map((item) => item.newName),
        ["\u0130stanbul-guide.txt", "other-guide.txt"]
    );

    // 5. Pre-aborted lifecycleSignal returns null immediately without mounting modal; truncated sibling probe shows warning banner.
    const documentObject = new MockDocument();
    const overlays = STRATOMICON_UI.overlays.createOverlayService({ documentObject });
    const abortedController = new AbortController();
    abortedController.abort();
    const state = createInitialExplorerState(STRATOMICON_UI);
    state.capabilities = { ...state.capabilities, canWrite: true, mode: "system", pathSeparator: "/" };
    t.after(() => {
        overlays.dispose();
    });

    const preAborted = await openBatchRenameModal({
        adapter: {},
        documentObject,
        entries: sample,
        lifecycleSignal: abortedController.signal,
        overlays,
        state,
    });
    assert.equal(preAborted, null);
    assert.equal(overlays.isModalOpen(), false);

    const liveController = new AbortController();
    t.after(() => {
        liveController.abort();
    });
    const truncatedPromise = openBatchRenameModal({
        adapter: {
            async listDirectory() {
                return { entries: sample, parentPath: "/home/stefan", path: "/home/stefan/docs", truncated: true };
            },
        },
        documentObject,
        entries: sample,
        lifecycleSignal: liveController.signal,
        overlays,
        state,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const bannerNode = documentObject.body.querySelector("[data-sf-batch-banner]");
    assert.ok(bannerNode !== null && bannerNode.textContent.includes("incomplete"));
    documentObject.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(await truncatedPromise, null);
});

test("computeBatchRenamePlan rejects case-folded source collisions when caseInsensitive is true and preserves fast-path Unicode replacement", () => {
    // 1. Linux Vault with Note.nom and note.nom under the same parent must fail closed instead of dropping one step.
    const vaultCollisionEntries = [
        makeEntry({ mode: "vault", name: "Note.nom", parent: "docs" }),
        makeEntry({ mode: "vault", name: "note.nom", parent: "docs" }),
    ];
    const vaultCollisionPlan = computeBatchRenamePlan(
        vaultCollisionEntries,
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "doc-{n}",
            start: 1,
        },
        { caseInsensitive: true, mode: "vault", separator: "/" }
    );
    assert.equal(vaultCollisionPlan.canExecute, false, "case-folded source collision in Vault must block execution");
    assert.equal(vaultCollisionPlan.steps.length, 0);
    assert.equal(vaultCollisionPlan.items[0].status, "error");
    assert.equal(vaultCollisionPlan.items[1].status, "error");

    // Same names on case-sensitive Linux system mode succeed cleanly with 2 steps.
    const linuxDistinctPlan = computeBatchRenamePlan(
        [
            makeEntry({ name: "Note.txt", parent: "/home/stefan/docs" }),
            makeEntry({ name: "note.txt", parent: "/home/stefan/docs" }),
        ],
        {
            ...createDefaultBatchRenameSpec(),
            digits: 2,
            keepExtension: true,
            mode: BATCH_RENAME_MODES.PATTERN,
            pattern: "doc-{n}",
            start: 1,
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(linuxDistinctPlan.canExecute, true);
    assert.equal(linuxDistinctPlan.steps.length, 2);

    // 2. Case-insensitive literal replacement fast path (single, replace-all, no-match) and Turkish İ boundary safety.
    const fastReplacePlan = computeBatchRenamePlan(
        [
            makeEntry({ name: "Foo-FOO-foo.txt", parent: "/home/stefan/docs" }),
            makeEntry({ name: "unchanged.txt", parent: "/home/stefan/docs" }),
        ],
        {
            ...createDefaultBatchRenameSpec(),
            findText: "foo",
            keepExtension: true,
            matchCase: false,
            mode: BATCH_RENAME_MODES.REPLACE,
            replaceAll: false,
            replaceText: "bar",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(fastReplacePlan.canExecute, true);
    assert.deepEqual(
        fastReplacePlan.items.map((item) => item.newName),
        ["bar-FOO-foo.txt", "unchanged.txt"]
    );

    const turkishBoundaryPlan = computeBatchRenamePlan(
        [makeEntry({ name: "\u0130stanbul.txt", parent: "/home/stefan/docs" })],
        {
            ...createDefaultBatchRenameSpec(),
            findText: "i",
            keepExtension: true,
            matchCase: false,
            mode: BATCH_RENAME_MODES.REPLACE,
            replaceAll: true,
            replaceText: "x",
        },
        { caseInsensitive: false, mode: "system", separator: "/" }
    );
    assert.equal(
        turkishBoundaryPlan.items[0].newName,
        "\u0130stanbul.txt",
        "searching for 'i' must not split expanding Turkish 'İ' code point"
    );
});
