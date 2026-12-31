// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    completeAddressPath,
    computeAddressCompletionSeed,
    createTypeaheadController,
    isPathCompatibleWithMode,
    isPrintableTypeaheadKey,
    reorderPinnedPaths,
    resolveLocalPathLinkCandidate,
    resolveSessionRestorePlan,
} from "../ui/domain/file_browser_navigation_helpers.js";

function makePaneRow(name, path) {
    return {
        depth: 0,
        entry: { isDir: true, name, path },
        expanded: false,
    };
}

test("isPrintableTypeaheadKey accepts single printable keys and rejects modifiers, IME, controls, and reserved keys", () => {
    const acceptedKeys = ["a", "Z", "0", "9", ".", "-", "_", "~", "é", "ü"];
    for (const key of acceptedKeys) {
        assert.equal(
            isPrintableTypeaheadKey({ altKey: false, ctrlKey: false, isComposing: false, key, metaKey: false }),
            true,
            `expected printable key ${JSON.stringify(key)} to be accepted`
        );
    }

    assert.equal(
        isPrintableTypeaheadKey({ altKey: false, ctrlKey: false, isComposing: false, key: "D", metaKey: false, shiftKey: true }),
        true,
        "Shift+letter stays printable for type-ahead"
    );

    const rejectedEvents = [
        null,
        undefined,
        {},
        { key: 42 },
        { key: "" },
        { key: "Enter" },
        { key: "Escape" },
        { key: "ArrowDown" },
        { key: "Backspace" },
        { key: "Tab" },
        { key: " " },
        { key: "/" },
        { key: "?" },
        { key: "\x00" },
        { key: "\t" },
        { key: "\n" },
        { key: "\r" },
        { key: "\x1f" },
        { key: "\x7f" },
        { ctrlKey: true, key: "a" },
        { altKey: true, key: "d" },
        { key: "f", metaKey: true },
        { isComposing: true, key: "a" },
    ];
    for (const event of rejectedEvents) {
        assert.equal(
            isPrintableTypeaheadKey(event),
            false,
            `expected event ${JSON.stringify(event)} to be rejected`
        );
    }

    const controller = createTypeaheadController();
    assert.equal(controller.isTypeaheadKey, isPrintableTypeaheadKey);
    controller.dispose();
});

test("createTypeaheadController matches prefixes, refines in place, cycles on repeated key, and wraps around", (testContext) => {
    const rows = [
        makePaneRow("alpha", "/alpha"),
        makePaneRow("delta", "/delta"),
        makePaneRow("docs", "/docs"),
        makePaneRow("downloads", "/downloads"),
        makePaneRow("zebra", "/zebra"),
    ];
    const controller = createTypeaheadController({ timeoutMs: 700 });
    testContext.after(() => controller.dispose());

    // Initial single-char match starts at 0 when cursor is absent.
    assert.deepEqual(controller.handleKey("left", "D", rows, null), {
        buffer: "d",
        matchedPath: "/delta",
    });

    // Multi-char refinement advances to "docs" from current cursor "/delta".
    assert.deepEqual(controller.handleKey("left", "o", rows, "/delta"), {
        buffer: "do",
        matchedPath: "/docs",
    });

    // Further refinement stays on "/docs" while it still matches.
    assert.deepEqual(controller.handleKey("left", "c", rows, "/docs"), {
        buffer: "doc",
        matchedPath: "/docs",
    });

    // Reset and verify repeated same-key cycling wraps around across all "d*" rows.
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "d", rows, null), {
        buffer: "d",
        matchedPath: "/delta",
    });
    assert.deepEqual(controller.handleKey("left", "d", rows, "/delta"), {
        buffer: "d",
        matchedPath: "/docs",
    });
    assert.deepEqual(controller.handleKey("left", "d", rows, "/docs"), {
        buffer: "d",
        matchedPath: "/downloads",
    });
    assert.deepEqual(controller.handleKey("left", "d", rows, "/downloads"), {
        buffer: "d",
        matchedPath: "/delta",
    });

    // Single-char press after reset on an existing matching item advances to the next match.
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "d", rows, "/docs"), {
        buffer: "d",
        matchedPath: "/downloads",
    });

    // Single matching entry wraps around back onto itself.
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "z", rows, "/zebra"), {
        buffer: "z",
        matchedPath: "/zebra",
    });

    // Repeated same key prefers an actual multi-character prefix ("dd*") before falling back to cycling.
    const doubleLetterRows = [
        makePaneRow("delta", "/delta"),
        makePaneRow("ddos", "/ddos"),
        makePaneRow("docs", "/docs"),
    ];
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "d", doubleLetterRows, null), {
        buffer: "d",
        matchedPath: "/delta",
    });
    assert.deepEqual(controller.handleKey("left", "d", doubleLetterRows, "/delta"), {
        buffer: "dd",
        matchedPath: "/ddos",
    });
    assert.deepEqual(controller.handleKey("left", "d", doubleLetterRows, "/ddos"), {
        buffer: "d",
        matchedPath: "/docs",
    });

    // Flat entry rows ({ name, path }) are also supported directly.
    const flatRows = [
        { name: "alpha", path: "alpha" },
        { name: "beta", path: "beta" },
    ];
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "b", flatRows, null), {
        buffer: "b",
        matchedPath: "beta",
    });

    // Single-item row list wraps safely and non-matching prefixes preserve buffer with null match.
    const singleRow = [makePaneRow("notes", "/notes")];
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "n", singleRow, "/notes"), {
        buffer: "n",
        matchedPath: "/notes",
    });
    assert.deepEqual(controller.handleKey("left", "x", singleRow, "/notes"), {
        buffer: "nx",
        matchedPath: null,
    });
});

test("createTypeaheadController resets across pane switches, clamps timeout, caps buffer at 64 chars, and honors dispose", (testContext) => {
    testContext.mock.timers.enable({ apis: ["setTimeout"] });
    const rows = [
        makePaneRow("alpha", "/alpha"),
        makePaneRow("apricot", "/apricot"),
        makePaneRow("banana", "/banana"),
    ];

    // Default timeout = 700ms.
    const defaultController = createTypeaheadController();
    testContext.after(() => defaultController.dispose());
    assert.deepEqual(defaultController.handleKey("left", "a", rows, null), {
        buffer: "a",
        matchedPath: "/alpha",
    });
    testContext.mock.timers.tick(699);
    assert.deepEqual(defaultController.handleKey("left", "p", rows, "/alpha"), {
        buffer: "ap",
        matchedPath: "/apricot",
    });
    // Timer restarted on keypress; ticking 700ms expires the buffer.
    testContext.mock.timers.tick(700);
    assert.deepEqual(defaultController.handleKey("left", "b", rows, "/apricot"), {
        buffer: "b",
        matchedPath: "/banana",
    });

    // Pane switch resets accumulated buffer immediately.
    assert.deepEqual(defaultController.handleKey("right", "a", rows, null), {
        buffer: "a",
        matchedPath: "/alpha",
    });

    // Lower timeout clamp (10 -> 100ms) and upper clamp (99999 -> 5000ms) plus non-finite fallback (700ms).
    const fastController = createTypeaheadController({ timeoutMs: 10 });
    testContext.after(() => fastController.dispose());
    fastController.handleKey("left", "a", rows, null);
    testContext.mock.timers.tick(99);
    assert.equal(fastController.handleKey("left", "p", rows, "/alpha").buffer, "ap");
    testContext.mock.timers.tick(100);
    assert.equal(fastController.handleKey("left", "b", rows, "/apricot").buffer, "b");

    const slowController = createTypeaheadController({ timeoutMs: 99999 });
    testContext.after(() => slowController.dispose());
    slowController.handleKey("left", "a", rows, null);
    testContext.mock.timers.tick(4999);
    assert.equal(slowController.handleKey("left", "p", rows, "/alpha").buffer, "ap");
    testContext.mock.timers.tick(5000);
    assert.equal(slowController.handleKey("left", "b", rows, "/apricot").buffer, "b");

    const nanTimeoutController = createTypeaheadController({ timeoutMs: Number.NaN });
    testContext.after(() => nanTimeoutController.dispose());
    nanTimeoutController.handleKey("left", "a", rows, null);
    testContext.mock.timers.tick(699);
    assert.equal(nanTimeoutController.handleKey("left", "p", rows, "/alpha").buffer, "ap");

    // Buffer length is capped at 64 characters.
    const capController = createTypeaheadController();
    testContext.after(() => capController.dispose());
    let latestResult = { buffer: "", matchedPath: null };
    for (let index = 0; index < 72; index += 1) {
        const key = index % 2 === 0 ? "a" : "b";
        latestResult = capController.handleKey("left", key, rows, null);
    }
    assert.equal(latestResult.buffer.length, 64);
    assert.equal(latestResult.matchedPath, null);

    // Invalid inputs and post-dispose calls return empty inert results.
    assert.deepEqual(capController.handleKey("left", "", rows, null), { buffer: "", matchedPath: null });
    assert.deepEqual(capController.handleKey("left", "ab", rows, null), { buffer: "", matchedPath: null });
    assert.deepEqual(capController.handleKey("left", "a", [], null), { buffer: "", matchedPath: null });
    assert.deepEqual(capController.handleKey("left", "a", null, null), { buffer: "", matchedPath: null });

    capController.dispose();
    capController.dispose();
    assert.deepEqual(capController.handleKey("left", "a", rows, null), { buffer: "", matchedPath: null });
});

test("computeAddressCompletionSeed handles Vault, POSIX, tilde, Windows paths and rejects unsafe inputs", () => {
    // Vault mode valid cases (including leading dot prefix for hidden directories).
    assert.deepEqual(computeAddressCompletionSeed("", { mode: "vault" }), {
        parentDir: "",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed(".", { mode: "vault" }), {
        parentDir: "",
        prefix: ".",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("  do", { mode: "vault" }), {
        parentDir: "",
        prefix: "do",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("docs/", { mode: "vault" }), {
        parentDir: "docs",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("docs/specs/v1", { mode: "vault" }), {
        parentDir: "docs/specs",
        prefix: "v1",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("docs/a..b/c", { mode: "vault" }), {
        parentDir: "docs/a..b",
        prefix: "c",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("docs/a..b/", { mode: "vault" }), {
        parentDir: "docs/a..b",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(
        completeAddressPath(
            computeAddressCompletionSeed("docs/a..b/c", { mode: "vault" }),
            [{ isDir: true, name: "child" }],
            { appendSeparatorOnSingle: true, mode: "vault" }
        ),
        {
            candidates: ["docs/a..b/child"],
            completedValue: "docs/a..b/child/",
            index: 0,
        }
    );

    // Vault mode rejections.
    const unsafeVaultInputs = [
        "/leading/slash",
        "./relative",
        "..",
        "../escape",
        "docs/..",
        "docs/.. ",
        "docs/../other",
        "docs\\back",
        "C:drive",
        "docs%2Fsub",
        "docs%5csub",
        ".stratomicon/a",
        "docs//sub",
        "CON/sub",
        "docs/\x00bad",
        "docs/\u202Ebad",
        "a".repeat(4097),
    ];
    for (const rawInput of unsafeVaultInputs) {
        assert.equal(
            computeAddressCompletionSeed(rawInput, { mode: "vault" }),
            null,
            `expected unsafe vault seed ${JSON.stringify(rawInput)} to be rejected`
        );
    }

    // POSIX system mode valid cases.
    assert.deepEqual(computeAddressCompletionSeed("/", { mode: "system" }), {
        parentDir: "/",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("/et", { mode: "system" }), {
        parentDir: "/",
        prefix: "et",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("/home/stefan/", { mode: "system" }), {
        parentDir: "/home/stefan",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("  /home/stefan/Dev  ", { mode: "system" }), {
        parentDir: "/home/stefan",
        prefix: "Dev",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("/home/stefan/.co", { mode: "system" }), {
        parentDir: "/home/stefan",
        prefix: ".co",
        separator: "/",
        useTildePrefix: false,
    });

    // Tilde expansion (POSIX and Windows).
    assert.deepEqual(
        computeAddressCompletionSeed("~", { homePath: "/home/stefan", mode: "system", separator: "/" }),
        { parentDir: "/home/stefan", prefix: "", separator: "/", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~/", { homePath: "/home/stefan", mode: "system", separator: "/" }),
        { parentDir: "/home/stefan", prefix: "", separator: "/", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~/Doc", { homePath: "/home/stefan", mode: "system", separator: "/" }),
        { parentDir: "/home/stefan", prefix: "Doc", separator: "/", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~/Doc/", { homePath: "/home/stefan", mode: "system", separator: "/" }),
        { parentDir: "/home/stefan/Doc", prefix: "", separator: "/", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~\\Work", { homePath: "C:\\Users\\Stefan", mode: "system", separator: "\\" }),
        { parentDir: "C:\\Users\\Stefan", prefix: "Work", separator: "\\", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~\\", { homePath: "C:\\Users\\Stefan", mode: "system", separator: "\\" }),
        { parentDir: "C:\\Users\\Stefan", prefix: "", separator: "\\", useTildePrefix: true }
    );
    assert.deepEqual(
        computeAddressCompletionSeed("~", { homePath: "/", mode: "system", separator: "/" }),
        { parentDir: "/", prefix: "", separator: "/", useTildePrefix: true }
    );
    assert.equal(
        computeAddressCompletionSeed(`/${"a".repeat(4095)}`, { mode: "system" })?.prefix.length,
        4095,
        "exact 4096-character system input stays within bound"
    );
    assert.equal(computeAddressCompletionSeed("~", { homePath: "", mode: "system" }), null);
    assert.equal(computeAddressCompletionSeed("~/Doc", { mode: "system" }), null);

    // Windows absolute paths.
    assert.deepEqual(computeAddressCompletionSeed("C:\\", { mode: "system", separator: "\\" }), {
        parentDir: "C:\\",
        prefix: "",
        separator: "\\",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("C:/", { mode: "system" }), {
        parentDir: "C:/",
        prefix: "",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("C:\\Us", { mode: "system", separator: "\\" }), {
        parentDir: "C:\\",
        prefix: "Us",
        separator: "\\",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("C:/Users/St", { mode: "system" }), {
        parentDir: "C:/Users",
        prefix: "St",
        separator: "/",
        useTildePrefix: false,
    });
    assert.deepEqual(computeAddressCompletionSeed("C:\\Users\\Stefan\\", { mode: "system", separator: "\\" }), {
        parentDir: "C:\\Users\\Stefan",
        prefix: "",
        separator: "\\",
        useTildePrefix: false,
    });

    // System mode rejections.
    const unsafeSystemInputs = [
        "",
        "   ",
        "relative/dir",
        "C:",
        "//server/share",
        "//server/",
        "//",
        "\\\\server\\share",
        "//?/C:/Windows",
        "/home/stefan/../etc",
        "/home/stefan/..",
        "~/../etc",
        "C:\\Users\\..\\Windows",
        "C:\\Users\\file.txt:stream",
        "/home/stefan/\x00null",
        "/home/stefan/\u202Ebidi",
        `/${"a".repeat(4096)}`,
    ];
    for (const rawInput of unsafeSystemInputs) {
        assert.equal(
            computeAddressCompletionSeed(rawInput, { homePath: "/home/stefan", mode: "system" }),
            null,
            `expected unsafe system seed ${JSON.stringify(rawInput)} to be rejected`
        );
    }
    assert.equal(computeAddressCompletionSeed(null, { mode: "system" }), null);
});

test("completeAddressPath filters dirs, sorts naturally, computes LCP, cycles, appends single trailing sep, and skips unsafe names", () => {
    const posixEntries = [
        { isDir: false, name: "docs.txt", path: "/home/stefan/docs.txt" },
        { isDir: true, name: "Documents", path: "/home/stefan/Documents" },
        { isDir: true, name: "Downloads", path: "/home/stefan/Downloads" },
        { isDir: true, name: "DeletedDir", path: "/home/stefan/DeletedDir", trashId: "trash-1" },
        { isDir: true, name: "dir10", path: "/home/stefan/dir10" },
        { isDir: true, name: "dir2", path: "/home/stefan/dir2" },
        { isDir: true, name: "dir1", path: "/home/stefan/dir1" },
        { isDir: true, name: "../escape", path: "/home/escape" },
        { isDir: true, name: "bad\u202Edir", path: "/home/stefan/bad\u202Edir" },
        { isDir: true, name: "nested/slash", path: "/home/stefan/nested/slash" },
    ];

    // Natural sort order and LCP extension when multiple directories share a longer prefix.
    const lcpSeed = computeAddressCompletionSeed("/home/stefan/d", { mode: "system" });
    const lcpResult = completeAddressPath(lcpSeed, [
        { isDir: true, name: "Documents" },
        { isDir: true, name: "downloads" },
    ], { mode: "system" });
    assert.deepEqual(lcpResult, {
        candidates: ["/home/stefan/Documents", "/home/stefan/downloads"],
        completedValue: "/home/stefan/Do",
        index: -1,
    });

    // When prefix already equals LCP, forward and reverse pick index 0 or last.
    const cycleSeed = computeAddressCompletionSeed("/home/stefan/Do", { mode: "system" });
    const forwardCycle = completeAddressPath(cycleSeed, posixEntries, { mode: "system" });
    assert.deepEqual(forwardCycle, {
        candidates: ["/home/stefan/Documents", "/home/stefan/Downloads"],
        completedValue: "/home/stefan/Documents",
        index: 0,
    });
    const reverseCycle = completeAddressPath(cycleSeed, posixEntries, { mode: "system", reverse: true });
    assert.deepEqual(reverseCycle, {
        candidates: ["/home/stefan/Documents", "/home/stefan/Downloads"],
        completedValue: "/home/stefan/Downloads",
        index: 1,
    });

    // Natural numeric ordering (dir1, dir2, dir10) and exclusion of files, trashed dirs, and unsafe names.
    const naturalSeed = computeAddressCompletionSeed("/home/stefan/dir", { mode: "system" });
    const naturalResult = completeAddressPath(naturalSeed, posixEntries, { mode: "system" });
    assert.deepEqual(naturalResult.candidates, [
        "/home/stefan/dir1",
        "/home/stefan/dir2",
        "/home/stefan/dir10",
    ]);
    assert.equal(naturalResult.index, 0);
    assert.equal(naturalResult.completedValue, "/home/stefan/dir1");

    // Single match without vs with appendSeparatorOnSingle (POSIX and Windows).
    const singleSeed = computeAddressCompletionSeed("/home/stefan/Doc", { mode: "system" });
    assert.deepEqual(completeAddressPath(singleSeed, posixEntries, { mode: "system" }), {
        candidates: ["/home/stefan/Documents"],
        completedValue: "/home/stefan/Documents",
        index: 0,
    });
    assert.deepEqual(
        completeAddressPath(singleSeed, posixEntries, { appendSeparatorOnSingle: true, mode: "system" }),
        {
            candidates: ["/home/stefan/Documents"],
            completedValue: "/home/stefan/Documents/",
            index: 0,
        }
    );

    const windowsSeed = computeAddressCompletionSeed("C:\\Users\\St", { mode: "system", separator: "\\" });
    assert.deepEqual(
        completeAddressPath(
            windowsSeed,
            [
                { isDir: true, name: "Stefan" },
                { isDir: true, name: "Stefan:ads" },
            ],
            { appendSeparatorOnSingle: true, mode: "system" }
        ),
        {
            candidates: ["C:\\Users\\Stefan"],
            completedValue: "C:\\Users\\Stefan\\",
            index: 0,
        }
    );

    // Vault mode filters out .stratomicon and reserved names, joins cleanly from root.
    const vaultSeed = computeAddressCompletionSeed("", { mode: "vault" });
    const vaultResult = completeAddressPath(
        vaultSeed,
        [
            { isDir: true, name: ".stratomicon" },
            { isDir: true, name: "CON" },
            { isDir: true, name: "docs" },
            { isDir: false, name: "notes.nom" },
        ],
        { appendSeparatorOnSingle: true, mode: "vault" }
    );
    assert.deepEqual(vaultResult, {
        candidates: ["docs"],
        completedValue: "docs/",
        index: 0,
    });

    // Does not emit unsafe ".." as an intermediate LCP completion.
    const dotDotSeed = computeAddressCompletionSeed("/home/stefan/.", { mode: "system" });
    const dotDotResult = completeAddressPath(
        dotDotSeed,
        [
            { isDir: true, name: "..alpha" },
            { isDir: true, name: "..beta" },
        ],
        { mode: "system" }
    );
    assert.equal(dotDotResult.completedValue, "/home/stefan/..alpha");
    assert.equal(dotDotResult.index, 0);

    // Root-level single match appends separator without doubling and deduplicates entries.
    const posixRootSeed = computeAddressCompletionSeed("/et", { mode: "system" });
    assert.deepEqual(
        completeAddressPath(
            posixRootSeed,
            [
                { isDir: true, name: "etc", trashId: null },
                { isDir: true, name: "etc", trashId: undefined },
                { isDir: true, name: "etc-trashed", trashId: "" },
            ],
            { appendSeparatorOnSingle: true, mode: "system" }
        ),
        {
            candidates: ["/etc"],
            completedValue: "/etc/",
            index: 0,
        }
    );

    const windowsRootSeed = computeAddressCompletionSeed("C:\\Us", { mode: "system", separator: "\\" });
    assert.deepEqual(
        completeAddressPath(windowsRootSeed, [{ isDir: true, name: "Users" }], {
            appendSeparatorOnSingle: true,
            mode: "system",
        }),
        {
            candidates: ["C:\\Users"],
            completedValue: "C:\\Users\\",
            index: 0,
        }
    );

    // Zero matches and invalid arguments.
    const missingSeed = computeAddressCompletionSeed("/home/stefan/zzz", { mode: "system" });
    assert.deepEqual(completeAddressPath(missingSeed, posixEntries, { mode: "system" }), {
        candidates: [],
        completedValue: null,
        index: -1,
    });
    assert.deepEqual(completeAddressPath(null, posixEntries, { mode: "system" }), {
        candidates: [],
        completedValue: null,
        index: -1,
    });
});

test("reorderPinnedPaths handles before/after moves, no-ops, immutability, POSIX case sensitivity, and Windows case folding", () => {
    const vaultPins = ["alpha", "beta", "gamma", "delta"];
    const originalSnapshot = [...vaultPins];

    // Forward and backward moves.
    assert.deepEqual(reorderPinnedPaths(vaultPins, "alpha", "gamma", "before", "vault"), [
        "beta",
        "alpha",
        "gamma",
        "delta",
    ]);
    assert.deepEqual(reorderPinnedPaths(vaultPins, "alpha", "gamma", "after", "vault"), [
        "beta",
        "gamma",
        "alpha",
        "delta",
    ]);
    assert.deepEqual(reorderPinnedPaths(vaultPins, "delta", "beta", "before", "vault"), [
        "alpha",
        "delta",
        "beta",
        "gamma",
    ]);
    assert.deepEqual(reorderPinnedPaths(vaultPins, "delta", "alpha", "after", "vault"), [
        "alpha",
        "delta",
        "beta",
        "gamma",
    ]);
    assert.deepEqual(reorderPinnedPaths(vaultPins, "delta", "alpha", "before", "vault"), [
        "delta",
        "alpha",
        "beta",
        "gamma",
    ]);
    assert.deepEqual(reorderPinnedPaths(vaultPins, "alpha", "delta", "after", "vault"), [
        "beta",
        "gamma",
        "delta",
        "alpha",
    ]);

    // Original array is never mutated.
    assert.deepEqual(vaultPins, originalSnapshot);

    // Trailing slash normalization in vault mode.
    assert.deepEqual(reorderPinnedPaths(vaultPins, "delta/", "alpha/", "before", "vault"), [
        "delta",
        "alpha",
        "beta",
        "gamma",
    ]);

    // No-op moves return null.
    assert.equal(reorderPinnedPaths(vaultPins, "alpha", "beta", "before", "vault"), null);
    assert.equal(reorderPinnedPaths(vaultPins, "beta", "alpha", "after", "vault"), null);
    assert.equal(reorderPinnedPaths(vaultPins, "beta", "beta", "before", "vault"), null);
    assert.equal(reorderPinnedPaths(vaultPins, "missing", "beta", "before", "vault"), null);
    assert.equal(reorderPinnedPaths(vaultPins, "alpha", "missing", "before", "vault"), null);
    assert.equal(reorderPinnedPaths(vaultPins, "alpha", "gamma", "inside", "vault"), null);
    assert.equal(reorderPinnedPaths(["only"], "only", "only", "before", "vault"), null);

    // Windows drive paths fold case and slash separators while preserving stored casing.
    const windowsPins = ["C:\\Users\\Stefan\\Work", "D:\\Media", "C:\\Users\\Stefan\\Docs"];
    assert.deepEqual(
        reorderPinnedPaths(windowsPins, "c:/users/stefan/docs/", "c:/users/stefan/work", "before", "system"),
        ["C:\\Users\\Stefan\\Docs", "C:\\Users\\Stefan\\Work", "D:\\Media"]
    );
    assert.equal(
        reorderPinnedPaths(windowsPins, "c:/users/stefan/work", "C:\\Users\\Stefan\\Work", "after", "system"),
        null
    );

    // POSIX paths remain case-sensitive and support root "/".
    const posixPins = ["/", "/home/stefan/Work", "/home/stefan/Docs"];
    assert.equal(
        reorderPinnedPaths(posixPins, "/home/stefan/work", "/home/stefan/Docs", "after", "system"),
        null
    );
    assert.deepEqual(
        reorderPinnedPaths(posixPins, "/home/stefan/Docs/", "/", "before", "system"),
        ["/home/stefan/Docs", "/", "/home/stefan/Work"]
    );
});

test("isPathCompatibleWithMode and resolveSessionRestorePlan enforce mode compatibility, bounds, and disabled/prototype safety", () => {
    // System mode compatibility.
    assert.equal(isPathCompatibleWithMode("/home/stefan/Work", "system"), true);
    assert.equal(isPathCompatibleWithMode("/", "system"), true);
    assert.equal(isPathCompatibleWithMode("C:\\Users\\Stefan", "system"), true);
    assert.equal(isPathCompatibleWithMode(`/${"a".repeat(511)}`, "system"), true);
    assert.equal(isPathCompatibleWithMode(`/${"a".repeat(512)}`, "system"), false);
    assert.equal(isPathCompatibleWithMode("~", "system"), false);
    assert.equal(isPathCompatibleWithMode("~/Work", "system"), false);
    assert.equal(isPathCompatibleWithMode("docs/specs", "system"), false);
    assert.equal(isPathCompatibleWithMode("/home/../etc", "system"), false);
    assert.equal(isPathCompatibleWithMode("//server/share", "system"), false);
    assert.equal(isPathCompatibleWithMode("", "system"), false);
    assert.equal(isPathCompatibleWithMode(null, "system"), false);

    // Vault mode compatibility.
    assert.equal(isPathCompatibleWithMode("docs/specs", "vault"), true);
    assert.equal(isPathCompatibleWithMode("/home/stefan/Work", "vault"), false);
    assert.equal(isPathCompatibleWithMode("C:\\Users\\Stefan", "vault"), false);
    assert.equal(isPathCompatibleWithMode(".stratomicon/config.nom", "vault"), false);
    assert.equal(isPathCompatibleWithMode("../escape", "vault"), false);
    assert.equal(isPathCompatibleWithMode("", "vault"), false);

    // Disabled / missing config or capabilities.
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: false, sessionPath: "/home/stefan" },
            { mode: "system" }
        ),
        { path: null }
    );
    assert.deepEqual(resolveSessionRestorePlan(null, { mode: "system" }), { path: null });
    assert.deepEqual(
        resolveSessionRestorePlan({ restoreSession: true, sessionPath: "/home/stefan" }, null),
        { path: null }
    );

    // System mode restore returns validated single path.
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: true, sessionPath: "/home/stefan/Work" },
            { mode: "system" }
        ),
        { path: "/home/stefan/Work" }
    );

    // Vault mode restore accepts vault-relative path and rejects system path.
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: true, sessionPath: "docs/specs" },
            { mode: "vault" }
        ),
        { path: "docs/specs" }
    );
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: true, sessionPath: "/home/stefan/Work" },
            { mode: "vault" }
        ),
        { path: null }
    );
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: true, sessionPath: "docs/specs" },
            { mode: "system" }
        ),
        { path: null }
    );
    assert.deepEqual(
        resolveSessionRestorePlan(
            { restoreSession: true, sessionPath: "~/Work" },
            { mode: "system" }
        ),
        { path: null }
    );

    // Inherited prototype properties are ignored.
    const inheritedConfig = Object.create({
        restoreSession: true,
        sessionPath: "/home/stefan/Work",
    });
    assert.deepEqual(resolveSessionRestorePlan(inheritedConfig, { mode: "system" }), { path: null });
});

test("navigation helpers harden UNC seeds, safe LCP, astral LCP, control/BiDi type-ahead, Unicode keys, scalar limits, and strict booleans", (testContext) => {
    // Mixed-separator UNC inputs and UNC homePath expansions are rejected by computeAddressCompletionSeed.
    for (const uncInput of ["/\\server\\share", "\\/server/share", "\\\\server\\share", "//server/share"]) {
        assert.equal(
            computeAddressCompletionSeed(uncInput, { homePath: "/home/alice", mode: "system" }),
            null,
            `expected mixed-separator UNC seed ${JSON.stringify(uncInput)} to be rejected`
        );
    }
    assert.equal(
        computeAddressCompletionSeed("~/Docs", { homePath: "/\\server\\share", mode: "system" }),
        null
    );

    // completeAddressPath validates the LCP full path before returning an LCP completion.
    const dotSeed = computeAddressCompletionSeed("/home/alice/", { mode: "system" });
    const dotResult = completeAddressPath(
        dotSeed,
        [
            { isDir: true, name: ".local" },
            { isDir: true, name: ".cache" },
        ],
        { mode: "system" }
    );
    assert.equal(dotResult.completedValue, "/home/alice/.cache");
    assert.equal(dotResult.index, 0);

    const tripleDotSeed = computeAddressCompletionSeed("/home/alice/.", { mode: "system" });
    const tripleDotResult = completeAddressPath(
        tripleDotSeed,
        [
            { isDir: true, name: "...alpha" },
            { isDir: true, name: "...beta" },
        ],
        { mode: "system" }
    );
    assert.equal(tripleDotResult.completedValue, "/home/alice/...alpha");
    assert.equal(tripleDotResult.index, 0);

    const vaultInternalSeed = computeAddressCompletionSeed(".", { mode: "vault" });
    const vaultInternalResult = completeAddressPath(
        vaultInternalSeed,
        [
            { isDir: true, name: ".stratomiconA" },
            { isDir: true, name: ".stratomiconB" },
        ],
        { mode: "vault" }
    );
    assert.equal(vaultInternalResult.completedValue, ".stratomiconA");
    assert.equal(vaultInternalResult.index, 0);

    const vaultReservedSeed = computeAddressCompletionSeed("C", { mode: "vault" });
    const vaultReservedResult = completeAddressPath(
        vaultReservedSeed,
        [
            { isDir: true, name: "CON1" },
            { isDir: true, name: "CON2" },
        ],
        { mode: "vault" }
    );
    assert.equal(vaultReservedResult.completedValue, "CON1");
    assert.equal(vaultReservedResult.index, 0);

    // Astral surrogate pairs in LCP are never split into lone surrogates.
    const emojiSeed = computeAddressCompletionSeed("/home/alice/", { mode: "system" });
    const emojiResult = completeAddressPath(
        emojiSeed,
        [
            { isDir: true, name: "\u{1F600}a" },
            { isDir: true, name: "\u{1F601}b" },
        ],
        { mode: "system" }
    );
    assert.equal(emojiResult.completedValue, "/home/alice/\u{1F600}a");
    assert.equal(emojiResult.index, 0);

    const deseretResult = completeAddressPath(
        emojiSeed,
        [
            { isDir: true, name: "\u{10400}a" },
            { isDir: true, name: "\u{10428}b" },
        ],
        { mode: "system" }
    );
    assert.equal(deseretResult.completedValue, "/home/alice/\u{10400}");
    assert.equal(deseretResult.index, -1);

    // Strict trashId checks keep null/undefined and reject ""/0/false/string.
    const trashSeed = computeAddressCompletionSeed("/home/alice/d", { mode: "system" });
    const trashFiltered = completeAddressPath(
        trashSeed,
        [
            { isDir: true, name: "dir-ok-null", trashId: null },
            { isDir: true, name: "dir-ok-undef" },
            { isDir: true, name: "dir-bad-empty", trashId: "" },
            { isDir: true, name: "dir-bad-zero", trashId: 0 },
            { isDir: true, name: "dir-bad-false", trashId: false },
        ],
        { mode: "system" }
    );
    assert.deepEqual(trashFiltered.candidates, ["/home/alice/dir-ok-null", "/home/alice/dir-ok-undef"]);

    // Type-ahead blocks C1 controls, BiDi overrides, NUL, and lone surrogates in both key check and handleKey.
    const blockedKeys = ["\u0000", "\u0080", "\u0085", "\u009f", "\u061c", "\u200e", "\u202e", "\u2066", "\uD800"];
    const rows = [
        makePaneRow("\u0130stanbul", "/istanbul"),
        makePaneRow("\u0130zmir", "/izmir"),
        makePaneRow("alpha", "/alpha"),
    ];
    const controller = createTypeaheadController({ timeoutMs: 700 });
    testContext.after(() => controller.dispose());
    for (const key of blockedKeys) {
        assert.equal(
            isPrintableTypeaheadKey({ altKey: false, ctrlKey: false, isComposing: false, key, metaKey: false }),
            false,
            `expected control/BiDi key ${JSON.stringify(key)} to be rejected`
        );
        assert.deepEqual(controller.handleKey("left", key, rows, null), {
            buffer: "",
            matchedPath: null,
        });
    }

    // Length-changing lowercase key ("İ" -> "i\u0307") advances from active match and cycles on repeats.
    assert.deepEqual(controller.handleKey("left", "\u0130", rows, "/istanbul"), {
        buffer: "i\u0307",
        matchedPath: "/izmir",
    });
    assert.deepEqual(controller.handleKey("left", "\u0130", rows, "/izmir"), {
        buffer: "i\u0307",
        matchedPath: "/istanbul",
    });

    // ASCII "i" still matches Unicode "İstanbul" when rows mix malformed entries and flat entries.
    const mixedRows = [
        null,
        { entry: null },
        { name: "", path: "/empty" },
        makePaneRow("Alpha", "/alpha"),
        makePaneRow("\u0130stanbul", "/istanbul"),
        { name: "Beta", path: "/beta" },
    ];
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "i", mixedRows, "/alpha"), {
        buffer: "i",
        matchedPath: "/istanbul",
    });
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "b", mixedRows, "/alpha"), {
        buffer: "b",
        matchedPath: "/beta",
    });

    const doubleTurkishRows = [
        makePaneRow("\u0130stanbul", "/istanbul"),
        makePaneRow("\u0130\u0130double", "/iidouble"),
        makePaneRow("\u0130zmir", "/izmir"),
    ];
    controller.reset();
    assert.deepEqual(controller.handleKey("left", "\u0130", doubleTurkishRows, null), {
        buffer: "i\u0307",
        matchedPath: "/istanbul",
    });
    assert.deepEqual(controller.handleKey("left", "\u0130", doubleTurkishRows, "/istanbul"), {
        buffer: "i\u0307i\u0307",
        matchedPath: "/iidouble",
    });
    assert.deepEqual(controller.handleKey("left", "\u0130", doubleTurkishRows, "/iidouble"), {
        buffer: "i\u0307",
        matchedPath: "/izmir",
    });

    // isPathCompatibleWithMode enforces 512 Unicode scalar count and rejects unpaired surrogates.
    const exact512EmojiSystemPath = `/${"\u{1F600}".repeat(511)}`;
    const over512EmojiSystemPath = `/${"\u{1F600}".repeat(512)}`;
    assert.equal(isPathCompatibleWithMode(exact512EmojiSystemPath, "system"), true);
    assert.equal(isPathCompatibleWithMode(over512EmojiSystemPath, "system"), false);
    assert.equal(isPathCompatibleWithMode("/home/\uD800bad", "system"), false);
    assert.equal(isPathCompatibleWithMode("docs/\uDC00bad", "vault"), false);

    // resolveSessionRestorePlan enforces strict booleans (rejecting truthy strings like "false" or numbers).
    assert.deepEqual(
        resolveSessionRestorePlan(
            {
                restoreSession: "false",
                sessionPath: "/home/alice",
            },
            { mode: "system" }
        ),
        { path: null }
    );
    assert.deepEqual(
        resolveSessionRestorePlan(
            {
                restoreSession: true,
                sessionPath: "/home/alice",
            },
            { mode: "system" }
        ),
        { path: "/home/alice" }
    );
});

test("resolveLocalPathLinkCandidate resolves Desktop System-FS and Vault local_path targets safely", () => {
    const linuxSystemCaps = {
        homePath: "/home/stefan",
        mode: "system",
        pathSeparator: "/",
    };
    const windowsSystemCaps = {
        homePath: "C:\\Users\\Stefan",
        mode: "system",
        pathSeparator: "\\",
    };
    const vaultCaps = {
        homePath: "",
        mode: "vault",
        pathSeparator: "/",
    };

    // System mode: POSIX, tilde expansion, file:/// decoding, Windows drive normalization.
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/projects/", linuxSystemCaps, "/home/stefan/Vault"),
        { kind: "system", path: "/home/stefan/projects" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("~/projects/readme.txt", linuxSystemCaps, "/home/stefan/Vault"),
        { kind: "system", path: "/home/stefan/projects/readme.txt" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("~", linuxSystemCaps, "/home/stefan/Vault"),
        { kind: "system", path: "/home/stefan" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("file:///home/stefan/My%20Docs/spec.md", linuxSystemCaps, null),
        { kind: "system", path: "/home/stefan/My Docs/spec.md" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("file:///C:/Users/Stefan/My%20Docs/", windowsSystemCaps, null),
        { kind: "system", path: "C:\\Users\\Stefan\\My Docs" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("file:///C:/", windowsSystemCaps, null),
        { kind: "system", path: "C:\\" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("~/Docs/note.nom", windowsSystemCaps, null),
        { kind: "system", path: "C:\\Users\\Stefan\\Docs\\note.nom" }
    );

    // Vault mode: in-vault root, directory, file, and file:/// resolve to vault-relative paths.
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/Vault", vaultCaps, "/home/stefan/Vault"),
        { kind: "vault", path: "" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/Vault/notes/", vaultCaps, "/home/stefan/Vault"),
        { kind: "vault", path: "notes" }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("file:///home/stefan/Vault/notes/readme.nom", vaultCaps, "/home/stefan/Vault"),
        { kind: "vault", path: "notes/readme.nom" }
    );

    // Vault mode: out-of-vault paths, tilde shorthands, hidden .stratomicon, or missing activeVaultPath return outside_vault.
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/Outside/file.txt", vaultCaps, "/home/stefan/Vault"),
        { kind: "outside_vault", path: null }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("~/Vault/notes", vaultCaps, "/home/stefan/Vault"),
        { kind: "outside_vault", path: null }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/Vault/.stratomicon/config.nom", vaultCaps, "/home/stefan/Vault"),
        { kind: "outside_vault", path: null }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/stefan/Vault/notes", vaultCaps, null),
        { kind: "outside_vault", path: null }
    );

    // Invalid targets always fail closed as invalid in both modes.
    assert.deepEqual(
        resolveLocalPathLinkCandidate("file://evil.example/share", linuxSystemCaps, "/home/stefan/Vault"),
        { kind: "invalid", path: null }
    );
    assert.deepEqual(
        resolveLocalPathLinkCandidate("/home/../etc/passwd", vaultCaps, "/home/stefan/Vault"),
        { kind: "invalid", path: null }
    );
});
