// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import {
    clampNumber,
    createElement,
    createKbdBadge,
    createSvgIcon,
    isEditableTarget,
    readBoundingRect,
} from "../ui/kit/dom_helpers.js";
import { createOverlayService } from "../ui/kit/overlay_service.js";
import { createPointerDragController } from "../ui/kit/pointer_drag.js";
import {
    clearSelection,
    computeNormalizedRect,
    createSelectionState,
    moveCursor,
    reconcileSelection,
    selectAll,
    selectByMarqueeRect,
    selectRange,
    selectSingle,
    toggleItem,
} from "../ui/kit/selection_engine.js";
import { createShortcutManager, formatShortcutKey } from "../ui/kit/shortcut_manager.js";
import {
    activateTab,
    buildShellTabsPayload,
    closeSplit,
    closeTab,
    createSplitWorkspace,
    getActiveTab,
    getOppositePaneId,
    getTabFocusPath,
    goBack,
    goForward,
    moveTab,
    navigateTab,
    openSplit,
    openTab,
    setTabFocusPath,
} from "../ui/kit/split_workspace.js";

test("dom_helpers creates safe DOM nodes, SVG icons, and editable-target checks", () => {
    const doc = new MockDocument();
    const button = createElement(doc, "button", {
        attrs: { "data-test": "alpha" },
        className: "skit-btn",
        textContent: "<img onerror=alert(1)>",
        type: "button",
    });
    assert.equal(button.tagName, "BUTTON");
    assert.equal(button.textContent, "<img onerror=alert(1)>");
    assert.equal(button.getAttribute("data-test"), "alpha");

    const svg = createSvgIcon(doc, [["path", { d: "M0 0L10 10" }]], { className: "custom-svg" });
    assert.equal(svg.tagName, "SVG");
    assert.equal(svg.children.length, 1);
    assert.equal(svg.getAttribute("class"), "skit-icon custom-svg");

    const kbd = createKbdBadge(doc, "Ctrl");
    assert.equal(kbd.tagName, "KBD");
    assert.equal(kbd.textContent, "Ctrl");

    const input = doc.createElement("input");
    assert.equal(isEditableTarget(input), true);
    assert.equal(isEditableTarget(button), false);
});

test("split_workspace manages dual-pane tabs, history, cross-pane moves, and empty-pane collapse", () => {
    const workspace = createSplitWorkspace({ path: "docs", title: "docs" });
    assert.equal(workspace.split, false);
    assert.equal(workspace.focusedPaneId, "left");
    assert.equal(getOppositePaneId("left"), "right");
    assert.equal(getActiveTab(workspace, "left")?.location.path, "docs");

    navigateTab(workspace, "left", { path: "docs/specs", title: "specs" });
    assert.equal(getActiveTab(workspace, "left")?.location.path, "docs/specs");
    setTabFocusPath(workspace, "left", "docs/specs/contract.md");
    assert.equal(goBack(workspace, "left"), true);
    assert.equal(getActiveTab(workspace, "left")?.location.path, "docs");
    assert.equal(getTabFocusPath(workspace, "left"), null);
    setTabFocusPath(workspace, "left", "docs/specs");
    assert.equal(goForward(workspace, "left"), true);
    assert.equal(getActiveTab(workspace, "left")?.location.path, "docs/specs");
    assert.equal(getTabFocusPath(workspace, "left"), "docs/specs/contract.md");
    assert.equal(goBack(workspace, "left"), true);
    assert.equal(getTabFocusPath(workspace, "left"), "docs/specs");
    assert.equal(goForward(workspace, "left"), true);

    const secondTab = openTab(workspace, "left", { path: "images", title: "images" });
    assert.equal(workspace.panes.left.tabs.length, 2);
    assert.equal(getActiveTab(workspace, "left")?.id, secondTab.id);

    // Dropping a tab onto the right pane while unsplit auto-opens the split.
    const dropOutcome = moveTab(workspace, {
        sourcePaneId: "left",
        tabId: secondTab.id,
        targetIndex: 0,
        targetPaneId: "right",
    });
    assert.equal(dropOutcome.splitChanged, true);
    assert.equal(workspace.split, true);
    assert.equal(workspace.panes.left.tabs.length, 1);
    assert.equal(workspace.panes.right.tabs.length, 1);
    assert.equal(getActiveTab(workspace, "right")?.location.path, "images");

    const payload = buildShellTabsPayload(workspace, {
        onActivate() {},
        onClose() {},
        onContextMenu() {},
        onMoveTab() {},
        onNewTab() {},
    });
    assert.equal(payload.panes.left.tabs.length, 1);
    assert.equal(payload.panes.right?.tabs.length, 1);

    // Closing the last tab in left pane promotes right pane tabs into left and collapses split.
    const leftOnlyId = workspace.panes.left.tabs[0].id;
    const closeOutcome = closeTab(workspace, "left", leftOnlyId);
    assert.equal(closeOutcome.splitChanged, true);
    assert.equal(workspace.split, false);
    assert.equal(workspace.panes.left.tabs.length, 1);
    assert.equal(getActiveTab(workspace, "left")?.location.path, "images");

    openSplit(workspace, { path: "tests", title: "tests" });
    assert.equal(workspace.split, true);
    assert.equal(workspace.focusedPaneId, "right");
    activateTab(workspace, "left", workspace.panes.left.tabs[0].id);
    closeSplit(workspace);
    assert.equal(workspace.split, false);
    assert.equal(workspace.focusedPaneId, "left");
});

test("selection_engine supports single, Shift range, Ctrl toggle, Ctrl cursor move, and marquee hit-test", () => {
    const visible = ["a", "b", "c", "d", "e"];
    const selection = createSelectionState();

    selectSingle(selection, "b");
    assert.deepEqual([...selection.selectedIds], ["b"]);
    assert.equal(selection.cursorId, "b");

    selectRange(selection, visible, "d", false);
    assert.deepEqual([...selection.selectedIds], ["b", "c", "d"]);

    toggleItem(selection, "c");
    assert.deepEqual([...selection.selectedIds], ["b", "d"]);

    // Ctrl+Arrow moves cursor without changing selection.
    moveCursor(selection, visible, 1, { extend: false, preserveSelection: true });
    assert.equal(selection.cursorId, "d");
    assert.deepEqual([...selection.selectedIds], ["b", "d"]);

    // Shift+Arrow extends from anchor.
    moveCursor(selection, visible, 1, { extend: true, preserveSelection: false });
    assert.equal(selection.cursorId, "e");
    assert.ok(selection.selectedIds.has("e"));

    selectAll(selection, visible);
    assert.equal(selection.selectedIds.size, 5);

    reconcileSelection(selection, ["a", "c"]);
    assert.deepEqual([...selection.selectedIds], ["a", "c"]);

    // When cursor vanishes while another selected item remains, cursor moves to a remaining selection.
    clearSelection(selection);
    selectSingle(selection, "b");
    toggleItem(selection, "d");
    assert.equal(selection.cursorId, "d");
    reconcileSelection(selection, ["a", "b", "c"]);
    assert.deepEqual([...selection.selectedIds], ["b"]);
    assert.equal(selection.cursorId, "b");
    assert.equal(moveCursor(selection, ["a", "b", "c"], 1), "c");

    // If selection exists without a valid cursor, moveCursor continues from that selection instead of index 0.
    clearSelection(selection);
    selection.selectedIds.add("b");
    assert.equal(moveCursor(selection, ["a", "b", "c"], 1), "c");

    clearSelection(selection);
    const marquee = computeNormalizedRect(10, 10, 120, 75);
    selectByMarqueeRect(
        selection,
        [
            { id: "a", rect: { bottom: 30, left: 0, right: 100, top: 0 } },
            { id: "b", rect: { bottom: 70, left: 0, right: 100, top: 40 } },
            { id: "c", rect: { bottom: 130, left: 0, right: 100, top: 90 } },
        ],
        marquee,
        false
    );
    assert.deepEqual([...selection.selectedIds], ["a", "b"]);
});

test("pointer_drag activates after threshold, tracks Ctrl copy mode, drops on target, and cancels on Escape", () => {
    const doc = new MockDocument();
    const dropZone = doc.createElement("div");
    doc.body.appendChild(dropZone);

    const drops = [];
    const controller = createPointerDragController({
        documentObject: doc,
        globalObject: {
            addEventListener: doc.addEventListener.bind(doc),
            removeEventListener: doc.removeEventListener.bind(doc),
        },
        onDrop(payload) {
            drops.push(payload);
        },
        resolveDropTarget(pointerX, pointerY) {
            if (pointerX >= 100 && pointerY >= 100) {
                return { element: dropZone, label: "Drop into archive", target: { path: "archive" } };
            }
            return null;
        },
    });

    const sourceEl = doc.createElement("div");
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 1 },
        {
            items: ["a.txt", "b.txt"],
            label: "2 items",
            sourceElement: sourceEl,
            sourcePaneId: "left",
        }
    );

    // Move below threshold does not activate drag.
    doc.dispatchEvent({ clientX: 12, clientY: 12, ctrlKey: false, pointerId: 1, type: "pointermove" });
    assert.equal(controller.isDragging(), false);

    // Move past threshold onto drop target with Ctrl held -> copy mode.
    doc.dispatchEvent({ clientX: 120, clientY: 120, ctrlKey: true, pointerId: 1, type: "pointermove" });
    assert.equal(controller.isDragging(), true);
    assert.equal(dropZone.classList.contains("skit-drop-target"), true);

    doc.dispatchEvent({ clientX: 120, clientY: 120, ctrlKey: true, pointerId: 1, type: "pointerup" });
    assert.equal(controller.isDragging(), false);
    assert.equal(drops.length, 1);
    assert.equal(drops[0].mode, "copy");
    assert.deepEqual(drops[0].items, ["a.txt", "b.txt"]);
    assert.equal(drops[0].target.path, "archive");

    // Verify Escape cancels an active drag without emitting a drop.
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 2 },
        { items: ["c.txt"], label: "c.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 130, clientY: 130, ctrlKey: false, pointerId: 2, type: "pointermove" });
    assert.equal(controller.isDragging(), true);
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(controller.isDragging(), false);
    assert.equal(drops.length, 1);

    controller.dispose();
});

test("pointer_drag defers pointer capture until drag threshold is crossed so clicks and double-clicks are not retargeted", () => {
    const doc = new MockDocument();
    const captureHost = doc.createElement("div");
    const sourceEl = doc.createElement("div");
    captureHost.appendChild(sourceEl);
    doc.body.appendChild(captureHost);

    const capturedPointers = [];
    const releasedPointers = [];
    captureHost.setPointerCapture = (pointerId) => {
        capturedPointers.push(pointerId);
    };
    captureHost.releasePointerCapture = (pointerId) => {
        releasedPointers.push(pointerId);
    };

    const controller = createPointerDragController({
        documentObject: doc,
        globalObject: {
            addEventListener: doc.addEventListener.bind(doc),
            removeEventListener: doc.removeEventListener.bind(doc),
        },
        onDrop() {},
        resolveDropTarget() {
            return null;
        },
    });

    // Stationary click or double-click must never acquire pointer capture on the delegated host.
    controller.beginDrag(
        { button: 0, clientX: 40, clientY: 40, ctrlKey: false, currentTarget: captureHost, pointerId: 9 },
        { items: ["notes.txt"], label: "notes.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 42, clientY: 41, ctrlKey: false, pointerId: 9, type: "pointermove" });
    doc.dispatchEvent({ clientX: 42, clientY: 41, ctrlKey: false, pointerId: 9, type: "pointerup" });
    assert.deepEqual(capturedPointers, [], "stationary click must not call setPointerCapture");
    assert.deepEqual(releasedPointers, [], "stationary click must not call releasePointerCapture");
    assert.equal(controller.shouldSuppressClick(), false);

    // Drag moving past threshold acquires capture upon activation and releases on pointerup.
    controller.beginDrag(
        { button: 0, clientX: 40, clientY: 40, ctrlKey: false, currentTarget: captureHost, pointerId: 10 },
        { items: ["notes.txt"], label: "notes.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 43, clientY: 40, ctrlKey: false, pointerId: 10, type: "pointermove" });
    assert.deepEqual(capturedPointers, [], "sub-threshold movement must not capture pointer yet");
    doc.dispatchEvent({ clientX: 70, clientY: 40, ctrlKey: false, pointerId: 10, type: "pointermove" });
    assert.deepEqual(capturedPointers, [10], "crossing drag threshold must acquire pointer capture");
    doc.dispatchEvent({ clientX: 70, clientY: 40, ctrlKey: false, pointerId: 10, type: "pointerup" });
    assert.deepEqual(releasedPointers, [10], "ending active drag must release pointer capture");

    controller.dispose();
});

test("overlay_service provides safe-DOM prompt, confirm, popover, shortcuts modal, and clean dispose", async () => {
    const doc = new MockDocument();
    const overlay = createOverlayService({
        documentObject: doc,
        globalObject: {
            addEventListener: doc.addEventListener.bind(doc),
            innerHeight: 800,
            innerWidth: 1200,
            removeEventListener: doc.removeEventListener.bind(doc),
        },
        shell: {},
    });

    const promptPromise = overlay.prompt({
        confirmLabel: "New folder",
        defaultValue: "Untitled folder",
        title: "New folder",
        validate: (value) => (value.includes("/") ? "No slashes allowed." : null),
    });
    assert.equal(overlay.isModalOpen(), true);
    const input = doc.body.querySelector("[data-skit-prompt-input]");
    const confirmBtn = doc.body.querySelector("[data-skit-dialog-confirm]");
    assert.ok(input && confirmBtn);
    input.value = "Projects";
    confirmBtn.click();
    assert.equal(await promptPromise, "Projects");
    assert.equal(overlay.isModalOpen(), false);

    const anchor = doc.createElement("button");
    doc.body.appendChild(anchor);
    const popoverHandle = overlay.showPopover({
        anchor,
        ariaLabel: "Sort order",
        mount(container) {
            const item = doc.createElement("button");
            item.textContent = "Name";
            container.appendChild(item);
        },
    });
    assert.ok(doc.body.querySelector(".skit-popover"));
    popoverHandle.close();
    assert.equal(doc.body.querySelector(".skit-popover"), null);

    overlay.showShortcutsModal("Keyboard shortcuts", [
        {
            items: [{ description: "Rename", keys: ["F2"] }],
            title: "FILES",
        },
    ]);
    assert.equal(overlay.isModalOpen(), true);
    assert.ok(doc.body.textContent.includes("Keyboard shortcuts"));
    overlay.dispose();
    assert.equal(overlay.isModalOpen(), false);

    // Delegated shell.showPopover clears isPopoverOpen() when Shell dismisses externally.
    let shellCloseCleanup = null;
    const delegatedOverlay = createOverlayService({
        documentObject: doc,
        shell: {
            showPopover(spec) {
                const container = doc.createElement("div");
                shellCloseCleanup = spec.mount(container, () => {
                    shellCloseCleanup?.();
                });
                return {
                    close() {
                        shellCloseCleanup?.();
                    },
                };
            },
        },
    });
    delegatedOverlay.showPopover({
        anchor,
        ariaLabel: "Sort order",
        mount() {},
    });
    assert.equal(delegatedOverlay.isPopoverOpen(), true);
    delegatedOverlay.closePopover();
    assert.equal(delegatedOverlay.isPopoverOpen(), false);
    shellCloseCleanup?.();
    assert.equal(delegatedOverlay.isPopoverOpen(), false);
    delegatedOverlay.dispose();
});

test("overlay_service choose dialog supports Replace/Skip/Keep both, Apply to all, Escape, and shell.showDialog delegation", async () => {
    const doc = new MockDocument();
    const overlay = createOverlayService({
        documentObject: doc,
        shell: {},
    });

    // Local fallback choice dialog renders lead, message, buttons, and focuses Keep both by default.
    const firstPromise = overlay.choose({
        applyToAllLabel: "Apply to remaining 2 items",
        choices: [
            { id: "replace", label: "Replace", variant: "default" },
            { id: "skip", label: "Skip", variant: "default" },
            { defaultFocus: true, id: "rename", label: "Keep both", variant: "primary" },
        ],
        lead: "\u201Cstratomicon-files-0.1.0.nomp\u201D already exists in plugins.",
        message: "Replacing moves the one there now to the trash.",
        title: "File already exists",
        width: "md",
    });
    assert.equal(overlay.isModalOpen(), true);
    assert.ok(doc.body.textContent.includes("stratomicon-files-0.1.0.nomp"));
    assert.ok(doc.body.textContent.includes("Replacing moves the one there now to the trash."));
    const keepBothBtn = doc.body.querySelector('[data-skit-choice="rename"]');
    const replaceBtn = doc.body.querySelector('[data-skit-choice="replace"]');
    const applyAllCheckbox = doc.body.querySelector("[data-skit-choice-apply-all]");
    assert.ok(keepBothBtn && replaceBtn && applyAllCheckbox);
    assert.equal(doc.activeElement, keepBothBtn, "Keep both must be focused by default");

    applyAllCheckbox.checked = true;
    replaceBtn.click();
    assert.deepEqual(await firstPromise, { action: "replace", applyToAll: true });
    assert.equal(overlay.isModalOpen(), false);

    // Escape cancels and resolves null cleanly.
    const escPromise = overlay.choose({
        choices: [
            { id: "replace", label: "Replace" },
            { defaultFocus: true, id: "rename", label: "Keep both", variant: "primary" },
        ],
        lead: "a.txt already exists.",
        title: "File already exists",
    });
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(await escPromise, null);
    assert.equal(overlay.isModalOpen(), false);

    // Disposing while a local prompt or choice dialog is open settles pending promises cleanly.
    const pendingPrompt = overlay.prompt({ title: "Rename" });
    overlay.dispose();
    assert.equal(await pendingPrompt, null);

    // Delegated shell.showDialog path mounts body, focuses default choice, and settles null on dismiss.
    let shellDismiss = null;
    const delegated = createOverlayService({
        documentObject: doc,
        shell: {
            showDialog(spec) {
                const container = doc.createElement("div");
                const cleanup = spec.body(container);
                doc.body.appendChild(container);
                shellDismiss = () => {
                    cleanup?.();
                    container.remove();
                };
                return { close: shellDismiss };
            },
        },
    });
    const delegatedChoice = delegated.choose({
        choices: [
            { id: "replace", label: "Replace" },
            { defaultFocus: true, id: "rename", label: "Keep both", variant: "primary" },
        ],
        lead: "conflict.txt already exists.",
        title: "File already exists",
    });
    const delegatedKeepBtn = doc.body.querySelector('[data-skit-choice="rename"]');
    assert.ok(delegatedKeepBtn);
    assert.equal(doc.activeElement, delegatedKeepBtn);
    shellDismiss?.();
    assert.equal(await delegatedChoice, null);

    // When inactive shell.showDialog or showPopover returns a no-op, choose resolves null and open flags stay false.
    const inactiveOverlay = createOverlayService({
        documentObject: doc,
        shell: {
            showDialog() {
                return { close() {} };
            },
            showPopover() {
                return { close() {} };
            },
        },
    });
    assert.equal(
        await inactiveOverlay.choose({
            choices: [{ id: "skip", label: "Skip" }],
            lead: "x",
            title: "File already exists",
        }),
        null
    );
    assert.equal(inactiveOverlay.isModalOpen(), false);
    inactiveOverlay.showPopover({
        anchor: doc.createElement("button"),
        ariaLabel: "Sort order",
        mount() {},
    });
    assert.equal(inactiveOverlay.isPopoverOpen(), false);
});

test("shortcut_manager routes active-viewport shortcuts and suspends when modal or input is active", () => {
    const doc = new MockDocument();
    let active = true;
    let suspended = false;
    const triggered = [];

    const manager = createShortcutManager({
        bindings: [
            {
                action: () => triggered.push("new_folder"),
                combo: "Ctrl+Shift+N",
                description: "New folder",
                section: "FILES",
            },
            {
                action: () => triggered.push("rename"),
                combo: "F2",
                description: "Rename",
                section: "FILES",
            },
            {
                action: () => triggered.push("search"),
                combo: "/",
                description: "Search this folder",
                section: "MOVING AROUND",
            },
            {
                action: () => triggered.push("help"),
                combo: "?",
                description: "Keyboard shortcuts",
                section: "VIEW",
            },
            {
                action: () => triggered.push("tab_split"),
                combo: "Tab",
                description: "Switch split pane",
                section: "MOVING AROUND",
                when: () => false,
            },
        ],
        isActive: () => active,
        isSuspended: () => suspended,
    });

    const controller = new AbortController();
    manager.attach(doc, controller.signal);

    assert.equal(formatShortcutKey("ArrowLeft"), "←");

    doc.dispatchEvent({ ctrlKey: true, key: "N", shiftKey: true, type: "keydown" });
    assert.deepEqual(triggered, ["new_folder"]);

    // Shifted punctuation produced on real keyboards (Shift+ß => ? or Shift+7 => /) must match cleanly.
    doc.dispatchEvent({ key: "?", shiftKey: true, type: "keydown" });
    doc.dispatchEvent({ key: "/", shiftKey: true, type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search"]);

    // Events already handled (defaultPrevented) and bindings whose when() returns false are ignored.
    doc.dispatchEvent({ defaultPrevented: true, key: "F2", type: "keydown" });
    doc.dispatchEvent({ key: "Tab", type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search"]);

    // Ignored when focused inside an input element.
    const input = doc.createElement("input");
    doc.body.appendChild(input);
    input.dispatchEvent({ key: "/", type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search"]);

    // Ignored when suspended by modal.
    suspended = true;
    doc.dispatchEvent({ key: "F2", type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search"]);

    suspended = false;
    doc.dispatchEvent({ key: "F2", type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search", "rename"]);

    // Ignored when plugin does not own active viewport.
    active = false;
    doc.dispatchEvent({ key: "F2", type: "keydown" });
    assert.deepEqual(triggered, ["new_folder", "help", "search", "rename"]);

    controller.abort();
});

test("dom_helpers hardens null options, SVG tag allowlist, blocked attributes, prototype keys, and geometry bounds", () => {
    const doc = new MockDocument();

    // Null and undefined options must not throw.
    const plainDiv = createElement(doc, "div", null);
    assert.equal(plainDiv.tagName, "DIV");
    const defaultSvg = createSvgIcon(doc, [["circle", { cx: "12", cy: "12", r: "6" }]], null);
    assert.equal(defaultSvg.tagName, "SVG");
    assert.equal(defaultSvg.children.length, 1);

    // Block unsafe event handlers, executable URL attributes, non-strings, inherited keys, and proto keys.
    const inheritedProto = { "data-inherited": "should-not-copy" };
    const attrs = Object.assign(Object.create(inheritedProto), {
        "  OnClick ": "alert(1)",
        action: "https://evil.example",
        "data-safe": "ok",
        formaction: "javascript:alert(1)",
        href: "javascript:alert(1)",
        nonString: 123,
        onerror: "alert(2)",
        src: "https://evil.example/x.js",
        srcdoc: "<script>alert(1)</script>",
        "xlink:href": "javascript:alert(1)",
    });
    Object.defineProperty(attrs, "__proto__", { enumerable: true, value: "polluted" });
    Object.defineProperty(attrs, "constructor", { enumerable: true, value: "polluted" });
    Object.defineProperty(attrs, "prototype", { enumerable: true, value: "polluted" });

    const hardened = createElement(doc, "input", {
        attrs,
        disabled: true,
        hidden: true,
        placeholder: "Filter",
        title: "Search",
        type: "text",
    });
    assert.equal(hardened.disabled, true);
    assert.equal(hardened.hidden, true);
    assert.equal(hardened.placeholder, "Filter");
    assert.equal(hardened.title, "Search");
    assert.equal(hardened.getAttribute("data-safe"), "ok");
    assert.equal(hardened.getAttribute("data-inherited"), null, "inherited attributes must not copy");
    assert.equal(hardened.getAttribute("  OnClick "), null, "trimmed on* attributes must be blocked");
    assert.equal(hardened.getAttribute("onerror"), null, "on* attributes must be blocked");
    assert.equal(hardened.getAttribute("href"), null, "href attribute must be blocked");
    assert.equal(hardened.getAttribute("src"), null, "src attribute must be blocked");
    assert.equal(hardened.getAttribute("srcdoc"), null, "srcdoc attribute must be blocked");
    assert.equal(hardened.getAttribute("action"), null, "action attribute must be blocked");
    assert.equal(hardened.getAttribute("formaction"), null, "formaction attribute must be blocked");
    assert.equal(hardened.getAttribute("xlink:href"), null, "xlink:href attribute must be blocked");
    assert.equal(hardened.getAttribute("__proto__"), null, "__proto__ attribute must be blocked");
    assert.equal(hardened.getAttribute("constructor"), null, "constructor attribute must be blocked");
    assert.equal(hardened.getAttribute("prototype"), null, "prototype attribute must be blocked");
    assert.equal(hardened.getAttribute("nonString"), null, "non-string attribute values must be ignored");

    // createSvgIcon allows only safe primitive shape tags and skips dangerous tags.
    const mixedSvg = createSvgIcon(
        doc,
        [
            ["script", { type: "text/javascript" }],
            ["foreignObject", { width: "10" }],
            ["SCRIPT", {}],
            ["use", { "xlink:href": "#evil" }],
            ["circle", { cx: "1", cy: "1", onload: "alert(1)", r: "2" }],
            ["ellipse", { cx: "2", cy: "2", rx: "1", ry: "2" }],
            ["g", { opacity: "0.5" }],
            ["line", { x1: "0", x2: "1", y1: "0", y2: "1" }],
            ["path", { d: "M0 0" }],
            ["polygon", { points: "0,0 1,1" }],
            ["polyline", { points: "0,0 2,2" }],
            ["rect", { height: "4", width: "4" }],
        ],
        { fill: "none", strokeWidth: "2", viewBox: "0 0 16 16" }
    );
    assert.equal(mixedSvg.children.length, 8, "only the 8 safe SVG shape tags must be appended");
    assert.equal(mixedSvg.getAttribute("fill"), "none");
    assert.equal(mixedSvg.getAttribute("stroke-width"), "2");
    assert.equal(mixedSvg.getAttribute("viewBox"), "0 0 16 16");
    assert.equal(mixedSvg.children[0].getAttribute("onload"), null, "SVG shape onload must be blocked");

    // Fallback when createElementNS is unavailable and null shape attributes are passed.
    const fallbackDoc = { createElement: (tag) => doc.createElement(tag) };
    const fallbackSvg = createSvgIcon(fallbackDoc, [
        ["rect", { width: "10" }],
        ["path", null],
    ]);
    assert.equal(fallbackSvg.children.length, 2);

    // clampNumber, isEditableTarget, and readBoundingRect edge cases.
    assert.equal(clampNumber(Number.NaN, 5, 10), 5);
    assert.equal(clampNumber(Number.POSITIVE_INFINITY, 5, 10), 5);
    assert.equal(clampNumber(-10, 5, 10), 5);
    assert.equal(clampNumber(25, 5, 10), 10);
    assert.equal(clampNumber(7, 5, 10), 7);

    assert.equal(isEditableTarget(null), false);
    assert.equal(isEditableTarget("input"), false);
    assert.equal(isEditableTarget({ isContentEditable: true }), true);
    assert.equal(isEditableTarget({ tagName: "textarea" }), true);

    assert.equal(readBoundingRect(null), null);
    assert.equal(readBoundingRect({}), null);
    assert.equal(
        readBoundingRect({
            getBoundingClientRect: () => ({ bottom: Number.NaN, left: 0, right: 10, top: 0 }),
        }),
        null
    );
    assert.deepEqual(
        readBoundingRect({
            getBoundingClientRect: () => ({ bottom: 30, left: 10, right: 50, top: 10 }),
        }),
        { bottom: 30, height: 20, left: 10, right: 50, top: 10, width: 40 }
    );
});

test("split_workspace clears directory state on history navigation, guards unsplit right targeting, and bounds moves", () => {
    const workspace = createSplitWorkspace({ path: "docs", title: "docs" });

    // goBack and goForward must clear searchQuery, searchOpen, and expandedDirs.
    navigateTab(workspace, "left", { path: "docs/sub", title: "sub" });
    const leftTab = getActiveTab(workspace, "left");
    leftTab.searchQuery = "spec";
    leftTab.searchOpen = true;
    leftTab.expandedDirs.add("docs/sub/nested");

    assert.equal(goBack(workspace, "left"), true);
    assert.equal(leftTab.searchQuery, "", "goBack must clear searchQuery");
    assert.equal(leftTab.searchOpen, false, "goBack must clear searchOpen");
    assert.equal(leftTab.expandedDirs.size, 0, "goBack must clear expandedDirs");

    leftTab.searchQuery = "notes";
    leftTab.searchOpen = true;
    leftTab.expandedDirs.add("docs/archive");
    assert.equal(goForward(workspace, "left"), true);
    assert.equal(leftTab.searchQuery, "", "goForward must clear searchQuery");
    assert.equal(leftTab.searchOpen, false, "goForward must clear searchOpen");
    assert.equal(leftTab.expandedDirs.size, 0, "goForward must clear expandedDirs");

    // Targeting right while unsplit resolves cleanly to left without creating orphaned hidden right tabs.
    const openedWhileUnsplit = openTab(workspace, "right", { path: "notes", title: "notes" });
    assert.equal(workspace.panes.right.tabs.length, 0, "openTab on right while unsplit must not add to right");
    assert.equal(workspace.focusedPaneId, "left", "focusedPaneId must stay left while unsplit");
    assert.equal(workspace.panes.left.activeTabId, openedWhileUnsplit.id);

    // navigateTab targeting right while unsplit also resolves to left.
    const navigatedWhileUnsplit = navigateTab(workspace, "right", { path: "notes/2026", title: "2026" });
    assert.equal(workspace.panes.right.tabs.length, 0, "navigateTab on right while unsplit must not orphan right");
    assert.equal(navigatedWhileUnsplit?.id, openedWhileUnsplit.id);
    assert.equal(navigatedWhileUnsplit?.location.path, "notes/2026");

    // Reaching MAX_TABS_PER_PANE (32) reuses last tab and clears view/search/expanded state.
    while (workspace.panes.left.tabs.length < 32) {
        openTab(workspace, "left", { path: `dir-${workspace.panes.left.tabs.length}`, title: "dir" });
    }
    const lastTab = workspace.panes.left.tabs[31];
    lastTab.expandedDirs.add("dir-31/sub");
    lastTab.searchOpen = true;
    lastTab.searchQuery = "findme";
    lastTab.viewMode = "grid";

    const reused = openTab(workspace, "left", { path: "reused-dir", title: "reused-dir" });
    assert.equal(reused.id, lastTab.id);
    assert.equal(workspace.panes.left.tabs.length, 32);
    assert.equal(reused.expandedDirs.size, 0, "reused tab must clear expandedDirs");
    assert.equal(reused.searchOpen, false, "reused tab must clear searchOpen");
    assert.equal(reused.searchQuery, "", "reused tab must clear searchQuery");
    assert.equal(reused.viewMode, null, "reused tab must reset viewMode");

    // moveTab rejects null request and rejects cross-pane move into a full pane (32 tabs).
    assert.deepEqual(moveTab(workspace, null), { moved: false, splitChanged: false });
    openSplit(workspace, { path: "right-root", title: "right-root" });
    const rightOnlyTab = workspace.panes.right.tabs[0];
    const blockedMove = moveTab(workspace, {
        sourcePaneId: "right",
        tabId: rightOnlyTab.id,
        targetIndex: 0,
        targetPaneId: "left",
    });
    assert.deepEqual(blockedMove, { moved: false, splitChanged: false });
    assert.equal(workspace.panes.right.tabs.length, 1, "rejected cross-pane move must keep source tab");

    // Non-finite and negative targetIndex values sanitize cleanly for reorder and cross-pane move.
    const secondWorkspace = createSplitWorkspace({ path: "a", title: "a" });
    const tabA = secondWorkspace.panes.left.tabs[0];
    const tabB = openTab(secondWorkspace, "left", { path: "b", title: "b" });
    const tabC = openTab(secondWorkspace, "left", { path: "c", title: "c" });
    const nanReorder = moveTab(secondWorkspace, {
        sourcePaneId: "left",
        tabId: tabA.id,
        targetIndex: Number.NaN,
        targetPaneId: "left",
    });
    assert.deepEqual(nanReorder, { moved: true, splitChanged: false });
    assert.deepEqual(
        secondWorkspace.panes.left.tabs.map((tab) => tab.id),
        [tabB.id, tabC.id, tabA.id]
    );

    const negReorder = moveTab(secondWorkspace, {
        sourcePaneId: "left",
        tabId: tabA.id,
        targetIndex: -99,
        targetPaneId: "left",
    });
    assert.deepEqual(negReorder, { moved: true, splitChanged: false });
    assert.equal(secondWorkspace.panes.left.tabs[0].id, tabA.id);

    // Cross-pane move with Infinity targetIndex appends to end of target pane.
    const crossInf = moveTab(secondWorkspace, {
        sourcePaneId: "left",
        tabId: tabC.id,
        targetIndex: Number.POSITIVE_INFINITY,
        targetPaneId: "right",
    });
    assert.deepEqual(crossInf, { moved: true, splitChanged: true });
    assert.equal(secondWorkspace.panes.right.tabs[0].id, tabC.id);

    // Moving sole right tab to left while workspace.split was false does not falsely claim splitChanged.
    const unsplitEdge = createSplitWorkspace({ path: "left-only", title: "left-only" });
    openSplit(unsplitEdge, { path: "r", title: "r" });
    const staleRightTab = unsplitEdge.panes.right.tabs[0];
    unsplitEdge.split = false;
    const edgeMove = moveTab(unsplitEdge, {
        sourcePaneId: "right",
        tabId: staleRightTab.id,
        targetIndex: 1,
        targetPaneId: "left",
    });
    assert.deepEqual(edgeMove, { moved: true, splitChanged: false });

    // Dragging sole unsplit left tab to right clones into a split pane.
    const singleWorkspace = createSplitWorkspace({ path: "solo", title: "solo" });
    const soloTabId = singleWorkspace.panes.left.tabs[0].id;
    const cloneSplit = moveTab(singleWorkspace, {
        sourcePaneId: "left",
        tabId: soloTabId,
        targetIndex: 0,
        targetPaneId: "right",
    });
    assert.deepEqual(cloneSplit, { moved: true, splitChanged: true });
    assert.equal(singleWorkspace.panes.left.tabs.length, 1);
    assert.equal(singleWorkspace.panes.right.tabs.length, 1);

    // History cap (64 entries) and replaceHistory behavior.
    const histWorkspace = createSplitWorkspace({ path: "h0", title: "h0" });
    for (let index = 1; index <= 70; index += 1) {
        navigateTab(histWorkspace, "left", { path: `h${index}`, title: `h${index}` });
    }
    const histTab = getActiveTab(histWorkspace, "left");
    assert.equal(histTab.history.length, 64);
    navigateTab(histWorkspace, "left", { path: "replaced", title: "replaced" }, { replaceHistory: true });
    assert.equal(histTab.location.path, "replaced");
    assert.equal(histTab.history.length, 64);

    // Closing final unsplit tab reopens fallback location cleanly.
    const closeLast = closeTab(histWorkspace, "left", histTab.id, { path: "fallback", title: "fallback" });
    assert.deepEqual(closeLast, { closed: true, splitChanged: false });
    assert.equal(getActiveTab(histWorkspace, "left")?.location.path, "fallback");
    assert.deepEqual(closeTab(histWorkspace, /** @type {any} */ ("invalid"), "id"), {
        closed: false,
        splitChanged: false,
    });
    assert.deepEqual(closeTab(histWorkspace, "left", "missing-id"), {
        closed: false,
        splitChanged: false,
    });
    assert.deepEqual(
        moveTab(histWorkspace, {
            sourcePaneId: /** @type {any} */ ("invalid"),
            tabId: "x",
            targetIndex: 0,
            targetPaneId: "left",
        }),
        { moved: false, splitChanged: false }
    );
    assert.deepEqual(
        moveTab(histWorkspace, {
            sourcePaneId: "left",
            tabId: "missing-id",
            targetIndex: 0,
            targetPaneId: "right",
        }),
        { moved: false, splitChanged: false }
    );
    assert.equal(openSplit(histWorkspace), true);
    assert.equal(openSplit(histWorkspace), false, "second openSplit returns false and focuses right");
    assert.equal(histWorkspace.focusedPaneId, "right");
    assert.equal(closeSplit(histWorkspace, "left"), true);
    assert.equal(activateTab(histWorkspace, "left", "missing"), false);
    assert.equal(closeSplit(histWorkspace), false);
    assert.equal(goBack(histWorkspace, "left"), false);
    assert.equal(goForward(histWorkspace, "left"), false);
    setTabFocusPath(histWorkspace, "left", "");
    assert.equal(getTabFocusPath(histWorkspace, "left"), null);
});

test("selection_engine sanitizes non-finite coords/deltas, seeds extend anchor, supports baseSelectedIds marquee, and requires strict overlap", () => {
    // computeNormalizedRect sanitizes non-finite inputs.
    assert.deepEqual(computeNormalizedRect(Number.NaN, 10, Number.POSITIVE_INFINITY, -5), {
        bottom: 10,
        height: 15,
        left: 0,
        right: 0,
        top: -5,
        width: 0,
    });

    const visible = ["a", "b", "c", "d"];
    const selection = createSelectionState();
    selectSingle(selection, "b");

    // moveCursor rejects NaN, Infinity, -Infinity, and non-numbers cleanly without mutating state.
    assert.equal(moveCursor(selection, visible, Number.NaN), "b");
    assert.equal(moveCursor(selection, visible, Number.POSITIVE_INFINITY), "b");
    assert.equal(moveCursor(selection, visible, Number.NEGATIVE_INFINITY), "b");
    assert.equal(moveCursor(selection, visible, /** @type {any} */ ("2")), "b");
    assert.deepEqual([...selection.selectedIds], ["b"]);

    // Fractional finite deltas truncate cleanly.
    assert.equal(moveCursor(selection, visible, 1.9), "c");
    assert.equal(moveCursor(selection, visible, -1.9), "b");

    // Extending with Shift when anchorId is null seeds anchorId from currentIndex.
    clearSelection(selection);
    selection.selectedIds.add("b");
    selection.cursorId = "b";
    selection.anchorId = null;
    assert.equal(moveCursor(selection, visible, 2, { extend: true }), "d");
    assert.equal(selection.anchorId, "b", "extend must seed anchorId from currentIndex");
    assert.deepEqual([...selection.selectedIds], ["b", "c", "d"]);

    // selectAll clears anchorId/cursorId on empty list and repairs stale pointers on non-empty list.
    selection.anchorId = "stale";
    selection.cursorId = "stale";
    selectAll(selection, []);
    assert.equal(selection.selectedIds.size, 0);
    assert.equal(selection.anchorId, null);
    assert.equal(selection.cursorId, null);

    selection.anchorId = "missing";
    selection.cursorId = "missing";
    selectAll(selection, ["x", "y", "z"]);
    assert.equal(selection.anchorId, "x");
    assert.equal(selection.cursorId, "z");

    // Non-additive marquee sets anchorId = firstHit, cursorId = lastHit, and clears both on empty hit.
    const itemRects = [
        { id: "a", rect: { bottom: 30, left: 0, right: 100, top: 0 } },
        { id: "b", rect: { bottom: 60, left: 0, right: 100, top: 30 } },
        { id: "c", rect: { bottom: 90, left: 0, right: 100, top: 60 } },
    ];
    selectByMarqueeRect(selection, itemRects, computeNormalizedRect(10, 10, 50, 50), { additive: false });
    assert.deepEqual([...selection.selectedIds], ["a", "b"]);
    assert.equal(selection.anchorId, "a");
    assert.equal(selection.cursorId, "b");

    // Touching edges (marquee top === 30, bottom === 60) must NOT match a (bottom 30) or c (top 60).
    selectByMarqueeRect(selection, itemRects, computeNormalizedRect(10, 30, 50, 60), { additive: false });
    assert.deepEqual([...selection.selectedIds], ["b"], "edge-touching rects must not intersect");

    // Zero-area marquee must hit nothing and reset anchorId/cursorId to null.
    selectByMarqueeRect(selection, itemRects, computeNormalizedRect(10, 10, 10, 50), { additive: false });
    assert.equal(selection.selectedIds.size, 0);
    assert.equal(selection.anchorId, null);
    assert.equal(selection.cursorId, null);

    // Additive marquee with baseSelectedIds deselects earlier drag hits when marquee shrinks.
    selectSingle(selection, "a");
    const baseSnapshot = new Set(selection.selectedIds);
    selection.anchorId = null;
    selectByMarqueeRect(selection, itemRects, computeNormalizedRect(10, 35, 50, 80), {
        additive: true,
        baseSelectedIds: baseSnapshot,
    });
    assert.deepEqual([...selection.selectedIds], ["a", "b", "c"]);
    assert.equal(selection.anchorId, "b", "additive marquee seeds null anchorId to firstHit");
    assert.equal(selection.cursorId, "c");

    selectByMarqueeRect(selection, itemRects, computeNormalizedRect(10, 35, 50, 50), {
        additive: true,
        baseSelectedIds: baseSnapshot,
    });
    assert.deepEqual([...selection.selectedIds], ["a", "b"], "shrinking additive marquee must drop c");

    // reconcileSelection early-returns cleanly on empty state; empty moveCursor clears selection; missing selectRange is a no-op.
    clearSelection(selection);
    reconcileSelection(selection, visible);
    assert.equal(selection.selectedIds.size, 0);
    assert.equal(selection.cursorId, null);
    assert.equal(selection.anchorId, null);
    selectSingle(selection, "a");
    assert.equal(moveCursor(selection, [], 1), null);
    assert.equal(selection.selectedIds.size, 0);
    selectRange(selection, visible, "missing", false);
    assert.equal(selection.selectedIds.size, 0);
    selectByMarqueeRect(selection, [{ id: "bad", rect: /** @type {any} */ (null) }], computeNormalizedRect(0, 0, 50, 50), false);
    assert.equal(selection.selectedIds.size, 0);
});

test("pointer_drag guards beginDrag/dispose, batches reads before writes, handles pointerup errors, Control repeat, and timed click suppression", () => {
    const doc = new MockDocument();
    const dropZone = doc.createElement("div");
    const scrollContainer = doc.createElement("div");
    scrollContainer.scrollHeight = 500;
    scrollContainer.clientHeight = 200;
    scrollContainer.scrollTop = 100;
    scrollContainer.setBoundingRect({ bottom: 200, height: 200, left: 0, right: 300, top: 0, width: 300 });
    doc.body.append(dropZone, scrollContainer);

    // Track read vs write order during pointermove.
    const operationLog = [];
    const originalGetRect = scrollContainer.getBoundingClientRect.bind(scrollContainer);
    scrollContainer.getBoundingClientRect = () => {
        operationLog.push("read:scrollRect");
        return originalGetRect();
    };
    let scrollTopBacking = 100;
    Object.defineProperty(scrollContainer, "scrollTop", {
        get() {
            return scrollTopBacking;
        },
        set(nextValue) {
            operationLog.push("write:scrollTop");
            scrollTopBacking = nextValue;
        },
    });

    let classAddCount = 0;
    let classRemoveCount = 0;
    const origAdd = dropZone.classList.add.bind(dropZone.classList);
    const origRemove = dropZone.classList.remove.bind(dropZone.classList);
    dropZone.classList.add = (...names) => {
        if (names.includes("skit-drop-target")) {
            classAddCount += 1;
            operationLog.push("write:highlightAdd");
        }
        return origAdd(...names);
    };
    dropZone.classList.remove = (...names) => {
        if (names.includes("skit-drop-target")) {
            classRemoveCount += 1;
            operationLog.push("write:highlightRemove");
        }
        return origRemove(...names);
    };

    let currentTime = 1000;
    const scheduledTimers = new Map();
    let nextTimerId = 1;
    let resolveCount = 0;
    let shouldThrowInResolve = false;
    let cancelInsideResolve = false;
    const drops = [];
    let isDraggingInsideDrop = null;
    const dragStates = [];

    const controller = createPointerDragController({
        documentObject: doc,
        globalObject: {
            addEventListener: doc.addEventListener.bind(doc),
            clearTimeout(timerId) {
                scheduledTimers.delete(timerId);
            },
            removeEventListener: doc.removeEventListener.bind(doc),
            setTimeout(callback, delayMs) {
                const timerId = nextTimerId;
                nextTimerId += 1;
                scheduledTimers.set(timerId, { callback, delayMs });
                return timerId;
            },
        },
        now: () => currentTime,
        onDragStateChange(active) {
            dragStates.push(active);
        },
        onDrop(payload) {
            isDraggingInsideDrop = controller.isDragging();
            drops.push(payload);
        },
        resolveDropTarget(pointerX, pointerY, session) {
            resolveCount += 1;
            operationLog.push("read:resolveDropTarget");
            if (shouldThrowInResolve) {
                throw new Error("Simulated resolver failure");
            }
            if (cancelInsideResolve) {
                controller.cancel();
                return null;
            }
            return {
                element: dropZone,
                label: session.mode === "copy" ? "Copy to folder" : "Move to folder",
                scrollContainer,
                target: { path: "folder", x: pointerX, y: pointerY },
            };
        },
    });

    const sourceEl = doc.createElement("div");
    controller.beginDrag(
        { button: 0, clientX: 50, clientY: 50, ctrlKey: false, currentTarget: sourceEl, pointerId: 1 },
        { items: ["file.txt"], label: "file.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 80, clientY: 10, ctrlKey: false, pointerId: 1, type: "pointermove" });
    assert.equal(controller.isDragging(), true);

    // Invalid beginDrag calls must NOT cancel the currently active drag session.
    controller.beginDrag({ button: 2, clientX: 10, clientY: 10 }, { items: ["x"], label: "x" });
    controller.beginDrag({ button: 0, clientX: Number.NaN, clientY: 10 }, { items: ["x"], label: "x" });
    controller.beginDrag({ button: 0, clientX: 10, clientY: 10 }, { items: [], label: "empty" });
    assert.equal(controller.isDragging(), true, "invalid beginDrag must not cancel active drag");

    // Ghost uses left:0px, top:0px and translate3d transform.
    const ghost = doc.body.querySelector(".skit-drag-ghost");
    assert.ok(ghost);
    assert.equal(ghost.style.left, "0px");
    assert.equal(ghost.style.top, "0px");
    assert.equal(ghost.style.transform, "translate3d(94px, 22px, 0)");

    // Second move over same dropZone batches reads before writes and skips redundant highlight churn.
    operationLog.length = 0;
    const addsBefore = classAddCount;
    const removesBefore = classRemoveCount;
    const badge = ghost.querySelector(".skit-drag-ghost-mode");
    let badgeTextWrites = 0;
    const origTextDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Object.getPrototypeOf(badge)), "textContent");
    Object.defineProperty(badge, "textContent", {
        get() {
            return origTextDesc.get.call(this);
        },
        set(nextValue) {
            badgeTextWrites += 1;
            origTextDesc.set.call(this, nextValue);
        },
    });

    doc.dispatchEvent({ clientX: 85, clientY: 12, ctrlKey: false, pointerId: 1, type: "pointermove" });
    const firstWriteIndex = operationLog.findIndex((entry) => entry.startsWith("write:"));
    const lastReadIndex = operationLog.reduce(
        (lastIndex, entry, index) => (entry.startsWith("read:") ? index : lastIndex),
        -1
    );
    assert.ok(firstWriteIndex > lastReadIndex, `reads must precede writes: ${operationLog.join(",")}`);
    assert.equal(classAddCount, addsBefore, "same drop target must not re-add highlight class");
    assert.equal(classRemoveCount, removesBefore, "same drop target must not remove highlight class");
    assert.equal(badgeTextWrites, 0, "unchanged badge label must not rewrite textContent");
    assert.ok(scrollTopBacking < 100, "top edge auto-scroll must scroll upward");

    // Control keydown switches to copy once; repeat keydown and ctrlKey-still-held keyup are ignored.
    const resolvesBeforeCtrl = resolveCount;
    doc.dispatchEvent({ key: "Control", repeat: false, type: "keydown" });
    assert.equal(resolveCount, resolvesBeforeCtrl + 1);
    assert.equal(badgeTextWrites, 1, "changing mode label updates badge textContent once");
    doc.dispatchEvent({ key: "Control", repeat: true, type: "keydown" });
    doc.dispatchEvent({ key: "Control", repeat: false, type: "keydown" });
    assert.equal(resolveCount, resolvesBeforeCtrl + 1, "Control repeat/duplicate must not re-resolve");
    doc.dispatchEvent({ ctrlKey: true, key: "Control", type: "keyup" });
    assert.equal(resolveCount, resolvesBeforeCtrl + 1, "Control keyup while ctrlKey still held must be ignored");
    doc.dispatchEvent({ ctrlKey: false, key: "Control", type: "keyup" });
    assert.equal(resolveCount, resolvesBeforeCtrl + 2);
    doc.dispatchEvent({ ctrlKey: false, key: "Control", type: "keyup" });
    assert.equal(resolveCount, resolvesBeforeCtrl + 2, "redundant Control keyup in move mode must be ignored");

    // Escape calls handleCancel so click suppression is armed, and tracked timer cleans up listener on expiry.
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(controller.isDragging(), false);
    assert.equal(controller.shouldSuppressClick(), true, "Escape cancel must arm click suppression");
    assert.equal(scheduledTimers.size, 1, "armClickSuppression must schedule cleanup timer");
    assert.equal(doc.body.listeners.get("click")?.size ?? 0, 1);

    // Firing the cleanup timer detaches the capture click listener cleanly.
    const [[firstTimerId, timerEntry]] = scheduledTimers.entries();
    scheduledTimers.delete(firstTimerId);
    currentTime += 300;
    timerEntry.callback();
    assert.equal(controller.shouldSuppressClick(), false);
    assert.equal(doc.body.listeners.get("click")?.size ?? 0, 0, "expired suppression timer must detach click listener");

    // pointerup runs cancel() before onDrop(payload).
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 2 },
        { items: ["b.txt"], label: "b.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 60, clientY: 190, ctrlKey: false, pointerId: 2, type: "pointermove" });
    doc.dispatchEvent({ clientX: 60, clientY: 190, ctrlKey: false, pointerId: 2, type: "pointerup" });
    assert.equal(drops.length, 1);
    assert.equal(isDraggingInsideDrop, false, "cancel() must finish before onDrop runs");

    // Click within suppression window is prevented and cancels pending cleanup timer.
    let clickPrevented = false;
    let clickStopped = false;
    doc.dispatchEvent({
        preventDefault() {
            clickPrevented = true;
        },
        stopPropagation() {
            clickStopped = true;
        },
        type: "click",
    });
    assert.equal(clickPrevented, true);
    assert.equal(clickStopped, true);
    assert.equal(scheduledTimers.size, 0, "handled suppressed click must clear cleanup timer");

    // If resolveDropTarget throws on pointerup, finally still cleans up state and listeners.
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 3 },
        { items: ["c.txt"], label: "c.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 60, clientY: 60, ctrlKey: false, pointerId: 3, type: "pointermove" });
    shouldThrowInResolve = true;
    assert.throws(() => {
        doc.dispatchEvent({ clientX: 65, clientY: 65, ctrlKey: false, pointerId: 3, type: "pointerup" });
    }, /Simulated resolver failure/);
    shouldThrowInResolve = false;
    assert.equal(controller.isDragging(), false, "failed pointerup must still clean up active session");
    assert.equal(doc.body.querySelector(".skit-drag-ghost"), null, "failed pointerup must remove ghost");
    assert.equal(drops.length, 1);

    // Re-entrant cancel inside resolveDropTarget during pointerup does not throw or emit drop.
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 4 },
        { items: ["d.txt"], label: "d.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 60, clientY: 60, ctrlKey: false, pointerId: 4, type: "pointermove" });
    cancelInsideResolve = true;
    doc.dispatchEvent({ clientX: 65, clientY: 65, ctrlKey: false, pointerId: 4, type: "pointerup" });
    cancelInsideResolve = false;
    assert.equal(controller.isDragging(), false);
    assert.equal(drops.length, 1);

    // dispose() marks disposed, clears suppression timer, and blocks subsequent beginDrag.
    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 5 },
        { items: ["e.txt"], label: "e.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 60, clientY: 60, ctrlKey: false, pointerId: 5, type: "pointermove" });
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(scheduledTimers.size, 1);
    controller.dispose();
    assert.equal(scheduledTimers.size, 0, "dispose must clear pending click-suppression timer");

    controller.beginDrag(
        { button: 0, clientX: 10, clientY: 10, ctrlKey: false, currentTarget: sourceEl, pointerId: 6 },
        { items: ["after-dispose.txt"], label: "after-dispose.txt", sourceElement: sourceEl, sourcePaneId: "left" }
    );
    doc.dispatchEvent({ clientX: 90, clientY: 90, ctrlKey: false, pointerId: 6, type: "pointermove" });
    assert.equal(controller.isDragging(), false, "beginDrag after dispose must be a no-op");
    assert.ok(dragStates.includes(true) && dragStates.includes(false), "onDragStateChange must report transitions");
});

test("overlay_service enforces disposal guards, delegated modal tracking, popover handle isolation, nested Escape, and prompt Enter isolation", async () => {
    const doc = new MockDocument();
    const localOverlay = createOverlayService({
        documentObject: doc,
        globalObject: { innerHeight: 800, innerWidth: 1200 },
        shell: {},
    });

    // Local choose renders title via showCustomModal and closes any open popover first.
    const anchor = doc.createElement("button");
    doc.body.appendChild(anchor);
    localOverlay.showPopover({ anchor, ariaLabel: "Menu", mount() {} });
    assert.equal(localOverlay.isPopoverOpen(), true);

    const choosePromise = localOverlay.choose({
        choices: [
            { id: "skip", label: "Skip" },
            { defaultFocus: true, id: "rename", label: "Keep both", variant: "primary" },
        ],
        lead: "Duplicate file",
        title: "Conflict detected",
    });
    assert.equal(localOverlay.isPopoverOpen(), false, "choose must close active popover");
    assert.equal(doc.body.querySelector(".skit-dialog-title")?.textContent, "Conflict detected");
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(await choosePromise, null);

    // Local prompt stops Enter propagation after submission and supports selectStem.
    let bodyObservedEnter = false;
    const bodyEnterSpy = (event) => {
        if (event.key === "Enter") {
            bodyObservedEnter = true;
        }
    };
    doc.body.addEventListener("keydown", bodyEnterSpy);
    const promptPromise = localOverlay.prompt({
        defaultValue: "report.nom",
        selectStem: true,
        title: "Rename",
    });
    const promptInput = doc.body.querySelector("[data-skit-prompt-input]");
    assert.equal(promptInput.selectionStart, 0);
    assert.equal(promptInput.selectionEnd, 6, "selectStem must select before last extension dot");
    promptInput.value = "summary.nom";
    promptInput.dispatchEvent({ key: "Enter", type: "keydown" });
    assert.equal(await promptPromise, "summary.nom");
    assert.equal(bodyObservedEnter, false, "prompt Enter must call stopPropagation");
    doc.body.removeEventListener("keydown", bodyEnterSpy);

    // Nested local modals: Escape dismisses only the top-most modal and calls stopImmediatePropagation.
    const modalOne = localOverlay.showCustomModal({ body: "First modal", title: "One" });
    const modalTwo = localOverlay.showCustomModal({ body: "Second modal", title: "Two" });
    assert.equal(doc.body.querySelectorAll(".skit-modal-backdrop").length, 2);
    let immediateStopped = false;
    doc.dispatchEvent({
        key: "Escape",
        stopImmediatePropagation() {
            immediateStopped = true;
        },
        type: "keydown",
    });
    assert.equal(immediateStopped, true, "top-most modal Escape must call stopImmediatePropagation");
    assert.equal(doc.body.querySelectorAll(".skit-modal-backdrop").length, 1, "only top-most modal closes");
    assert.equal(localOverlay.isModalOpen(), true);
    doc.dispatchEvent({ key: "Escape", type: "keydown" });
    assert.equal(doc.body.querySelectorAll(".skit-modal-backdrop").length, 0);
    assert.equal(localOverlay.isModalOpen(), false);
    modalOne.close();
    modalTwo.close();

    // Local showPopover synchronous close during mount must not append DOM or attach listeners.
    const listenersBeforeSyncClose = doc.body.listeners.get("mousedown")?.size ?? 0;
    let syncMountCleanedUp = false;
    localOverlay.showPopover({
        anchor: null,
        ariaLabel: "Sync close",
        mount(_container, close) {
            close();
            return () => {
                syncMountCleanedUp = true;
            };
        },
    });
    assert.equal(doc.body.querySelector(".skit-popover"), null, "sync-closed popover must not append");
    assert.equal(localOverlay.isPopoverOpen(), false);
    assert.equal(doc.body.listeners.get("mousedown")?.size ?? 0, listenersBeforeSyncClose);
    assert.equal(syncMountCleanedUp, true);

    // Local showPopover with null/non-element anchor must not throw on outside mousedown.
    localOverlay.showPopover({
        anchor: /** @type {any} */ ({}),
        ariaLabel: "Null-safe anchor",
        mount() {},
    });
    assert.equal(localOverlay.isPopoverOpen(), true);
    doc.dispatchEvent({ target: doc.body, type: "mousedown" });
    assert.equal(localOverlay.isPopoverOpen(), false);

    // Local confirm closes active popover, handles cancel/backdrop, and resolves true on confirm.
    localOverlay.showPopover({ anchor, ariaLabel: "Before confirm", mount() {} });
    const confirmPromise = localOverlay.confirm({ body: "Delete item?", title: "Confirm" });
    assert.equal(localOverlay.isPopoverOpen(), false, "confirm must close active popover");
    doc.body.querySelector("[data-skit-dialog-confirm]").click();
    assert.equal(await confirmPromise, true);

    const cancelConfirmPromise = localOverlay.confirm({ body: "Delete item?", title: "Confirm" });
    doc.body.querySelector("[data-skit-dialog-cancel]").click();
    assert.equal(await cancelConfirmPromise, false);

    // Local prompt shows validation error and keeps modal open until valid or cancelled.
    const validatedPrompt = localOverlay.prompt({
        defaultValue: "bad/name",
        title: "Rename",
        validate: (value) => (value.includes("/") ? "Slash not allowed." : null),
    });
    const validatedInput = doc.body.querySelector("[data-skit-prompt-input]");
    const errorNode = doc.body.querySelector(".skit-dialog-error");
    doc.body.querySelector("[data-skit-dialog-confirm]").click();
    assert.equal(errorNode.hidden, false);
    assert.equal(errorNode.textContent, "Slash not allowed.");
    assert.equal(localOverlay.isModalOpen(), true);
    doc.body.querySelector("[data-skit-dialog-cancel]").click();
    assert.equal(await validatedPrompt, null);
    assert.ok(validatedInput);

    // Local choice supports ArrowRight/ArrowLeft button focus cycling and closeAll().
    const arrowChoice = localOverlay.choose({
        choices: [
            { id: "replace", label: "Replace" },
            { defaultFocus: true, id: "skip", label: "Skip" },
        ],
        lead: "File conflict",
        title: "Conflict",
    });
    const choiceActions = doc.body.querySelector(".skit-dialog-actions");
    choiceActions.dispatchEvent({ key: "ArrowRight", type: "keydown" });
    assert.equal(doc.activeElement.getAttribute("data-skit-choice"), "replace");
    localOverlay.closeAll();
    assert.equal(await arrowChoice, null);

    // showShortcutsModal renders multiple sections, key separators, and notes cleanly.
    const shortcutsHandle = localOverlay.showShortcutsModal("Shortcuts", [
        {
            items: [{ description: "Copy", keys: ["Ctrl", "+", "C"], note: "selection" }],
            title: "EDIT",
        },
        {
            items: [{ description: "Go back", keys: ["Alt", "+", "Left", "/", "Backspace"] }],
            title: "NAV",
        },
    ]);
    assert.equal(doc.body.querySelectorAll(".skit-shortcuts-section").length, 2);
    assert.equal(doc.body.querySelector(".skit-shortcuts-note")?.textContent, "selection");
    shortcutsHandle.close();

    // Post-dispose calls resolve immediately or return no-ops without touching DOM.
    localOverlay.dispose();
    assert.equal(await localOverlay.prompt({ title: "After dispose" }), null);
    assert.equal(await localOverlay.confirm({ title: "After dispose" }), false);
    assert.equal(
        await localOverlay.choose({ choices: [{ id: "ok", label: "Ok" }], title: "After dispose" }),
        null
    );
    localOverlay.showCustomModal({ body: "No-op", title: "After dispose" }).close();
    localOverlay.showPopover({ anchor, ariaLabel: "No-op", mount() {} }).close();
    assert.equal(doc.body.querySelector(".skit-modal-backdrop"), null);
    assert.equal(doc.body.querySelector(".skit-popover"), null);

    // Delegated overlay tests: prompt/confirm pending tracking, string-body mount wrapper, sync close, stale popover handle.
    let resolveDelegatedPrompt = null;
    let resolveDelegatedConfirm = null;
    let delegatedDialogMode = "normal";
    const popoverCleanups = [];
    const delegated = createOverlayService({
        documentObject: doc,
        shell: {
            showConfirm() {
                return new Promise((resolve) => {
                    resolveDelegatedConfirm = resolve;
                });
            },
            showDialog(spec) {
                assert.equal(typeof spec.body, "function", "delegated showCustomModal must always pass mount fn");
                if (delegatedDialogMode === "inactive") {
                    return { close() {} };
                }
                const container = doc.createElement("div");
                const cleanup = spec.body(container);
                if (delegatedDialogMode === "sync-dismiss") {
                    cleanup?.();
                    return { close() {} };
                }
                return {
                    close() {
                        cleanup?.();
                    },
                };
            },
            showPopover(spec) {
                const container = doc.createElement("div");
                let cleanup = null;
                const close = () => {
                    cleanup?.();
                };
                cleanup = spec.mount(container, close);
                popoverCleanups.push(close);
                return { close };
            },
            showPrompt() {
                return new Promise((resolve) => {
                    resolveDelegatedPrompt = resolve;
                });
            },
        },
    });

    // Delegated prompt and confirm update isModalOpen() and close any active popover.
    const handleA = delegated.showPopover({ anchor, ariaLabel: "Pop A", mount() {} });
    assert.equal(delegated.isPopoverOpen(), true);
    const delegatedPromptPromise = delegated.prompt({ title: "Delegated prompt" });
    assert.equal(delegated.isPopoverOpen(), false, "delegated prompt must close active popover");
    assert.equal(delegated.isModalOpen(), true, "isModalOpen must be true during delegated prompt");
    resolveDelegatedPrompt("hello");
    assert.equal(await delegatedPromptPromise, "hello");
    assert.equal(delegated.isModalOpen(), false);

    const delegatedConfirmPromise = delegated.confirm({ title: "Delegated confirm" });
    assert.equal(delegated.isModalOpen(), true, "isModalOpen must be true during delegated confirm");
    resolveDelegatedConfirm(true);
    assert.equal(await delegatedConfirmPromise, true);
    assert.equal(delegated.isModalOpen(), false);

    // Delegated string-body showCustomModal handles inactive shell and sync dismiss without stuck activeModalClosers.
    delegatedDialogMode = "inactive";
    delegated.showCustomModal({ body: "<b>Safe text</b>", title: "Inactive string body" });
    assert.equal(delegated.isModalOpen(), false, "inactive delegated string modal must not stick open");

    delegatedDialogMode = "sync-dismiss";
    delegated.showCustomModal({ body: "Dismissed during mount", title: "Sync dismiss" });
    assert.equal(delegated.isModalOpen(), false, "sync-dismissed delegated modal must not stick open");

    // Stale delegated popover handle A must NEVER close newer popover B, and sync-dismiss leaves closed.
    const stalePop = delegated.showPopover({ anchor, ariaLabel: "First", mount() {} });
    const newerPop = delegated.showPopover({ anchor, ariaLabel: "Second", mount() {} });
    assert.equal(delegated.isPopoverOpen(), true);
    stalePop.close();
    assert.equal(delegated.isPopoverOpen(), true, "stale delegated popover handle must not close newer popover");
    handleA.close();
    assert.equal(delegated.isPopoverOpen(), true);
    newerPop.close();
    assert.equal(delegated.isPopoverOpen(), false);

    // Synchronous close inside delegated showPopover mount must clean up and leave isPopoverOpen() false.
    let syncDelegatedCleanupRan = 0;
    delegated.showPopover({
        anchor,
        ariaLabel: "Sync delegated",
        mount(_container, shellClose) {
            shellClose();
            return () => {
                syncDelegatedCleanupRan += 1;
            };
        },
    });
    assert.equal(delegated.isPopoverOpen(), false);
    assert.equal(syncDelegatedCleanupRan, 1, "sync-closed delegated popover must invoke mount cleanup once");

    // Backdrop mousedown dismisses local modal cleanly.
    const backdropOverlay = createOverlayService({ documentObject: doc, shell: {} });
    const backdropConfirm = backdropOverlay.confirm({ body: "Dismiss?", title: "Backdrop" });
    const backdropEl = doc.body.querySelector(".skit-modal-backdrop");
    backdropEl.dispatchEvent({ target: backdropEl, type: "mousedown" });
    assert.equal(await backdropConfirm, false);
    assert.equal(backdropOverlay.isModalOpen(), false);
    backdropOverlay.dispose();

    // Synchronous throw in shell.showPrompt decrements pendingDelegatedModalCount cleanly.
    const throwingOverlay = createOverlayService({
        documentObject: doc,
        shell: {
            showPrompt() {
                throw new Error("Host unavailable");
            },
        },
    });
    await assert.rejects(() => throwingOverlay.prompt({ title: "Broken" }), /Host unavailable/);
    assert.equal(throwingOverlay.isModalOpen(), false);

    delegated.dispose();
});

test("shortcut_manager parses plus/space combos, rejects empty/IME events, buckets by key, and checks matchesSpec before when()", () => {
    const doc = new MockDocument();
    const triggered = [];
    const whenCalls = [];

    const manager = createShortcutManager({
        bindings: [
            {
                action: () => triggered.push("empty"),
                combo: "",
                description: "Invalid empty",
                section: "TEST",
            },
            {
                action: () => triggered.push("mod_only"),
                combo: "Ctrl+",
                description: "Invalid modifier only",
                section: "TEST",
            },
            {
                action: () => triggered.push("bare_plus"),
                combo: "+",
                description: "Zoom in bare",
                section: "VIEW",
            },
            {
                action: () => triggered.push("ctrl_plus"),
                combo: "Ctrl++",
                description: "Zoom in ctrl",
                section: "VIEW",
            },
            {
                action: () => triggered.push("word_plus"),
                combo: "Alt+plus",
                description: "Zoom in alt",
                section: "VIEW",
            },
            {
                action: () => triggered.push("space_char"),
                combo: " ",
                description: "Quick preview",
                section: "VIEW",
            },
            {
                action: () => triggered.push("ctrl_space"),
                combo: "Ctrl+ ",
                description: "Toggle item",
                section: "SELECTION",
            },
            {
                action: () => triggered.push("ctrl_enter"),
                combo: "Ctrl+Enter",
                description: "Open in split",
                section: "FILES",
                when() {
                    whenCalls.push("ctrl_enter");
                    return true;
                },
            },
            {
                action: () => triggered.push("enter_first"),
                combo: "Enter",
                description: "Enter blocked",
                section: "FILES",
                when() {
                    whenCalls.push("enter_first");
                    return false;
                },
            },
            {
                action: () => triggered.push("enter_second"),
                combo: "Enter",
                description: "Enter fallback",
                section: "FILES",
                when() {
                    whenCalls.push("enter_second");
                    return true;
                },
            },
            {
                action: () => triggered.push("other_key"),
                combo: "F5",
                description: "Copy",
                section: "FILES",
                when() {
                    whenCalls.push("f5");
                    return true;
                },
            },
        ],
        isActive: () => true,
        isSuspended: () => false,
    });

    // Empty / invalid combos never match empty key events.
    assert.equal(manager.handleKeyDown({ key: "", preventDefault() {}, stopPropagation() {} }), false);
    assert.equal(manager.handleKeyDown({ ctrlKey: true, key: "", preventDefault() {}, stopPropagation() {} }), false);

    // IME composition events are ignored completely.
    assert.equal(
        manager.handleKeyDown({ isComposing: true, key: "Enter", preventDefault() {}, stopPropagation() {} }),
        false
    );
    assert.equal(
        manager.handleKeyDown({ key: "Process", preventDefault() {}, stopPropagation() {} }),
        false
    );
    assert.deepEqual(whenCalls, [], "IME events must not evaluate when()");

    // Bare "+", "Ctrl++", "Alt+plus", " ", "Ctrl+ ", and Spacebar events match accurately.
    const makeKeyEvent = (fields) => ({
        altKey: false,
        ctrlKey: false,
        defaultPrevented: false,
        isComposing: false,
        key: "",
        metaKey: false,
        preventDefault() {},
        shiftKey: false,
        stopPropagation() {},
        target: doc.body,
        ...fields,
    });

    assert.equal(manager.handleKeyDown(makeKeyEvent({ key: "+", shiftKey: true })), true);
    assert.equal(manager.handleKeyDown(makeKeyEvent({ ctrlKey: true, key: "+" })), true);
    assert.equal(manager.handleKeyDown(makeKeyEvent({ altKey: true, key: "+" })), true);
    assert.equal(manager.handleKeyDown(makeKeyEvent({ key: " " })), true);
    assert.equal(manager.handleKeyDown(makeKeyEvent({ key: "Spacebar" })), true);
    assert.equal(manager.handleKeyDown(makeKeyEvent({ ctrlKey: true, key: " " })), true);
    assert.deepEqual(triggered, [
        "bare_plus",
        "ctrl_plus",
        "word_plus",
        "space_char",
        "space_char",
        "ctrl_space",
    ]);

    // Dispatch buckets by key and checks matchesSpec BEFORE calling when(), preserving order.
    whenCalls.length = 0;
    assert.equal(manager.handleKeyDown(makeKeyEvent({ key: "Enter" })), true);
    assert.deepEqual(
        whenCalls,
        ["enter_first", "enter_second"],
        "when() must not run for Ctrl+Enter or F5 when plain Enter is pressed"
    );
    assert.equal(triggered[triggered.length - 1], "enter_second");

    // Prototype keys on formatShortcutKey return literal key via Object.hasOwn.
    assert.equal(formatShortcutKey("constructor"), "constructor");
    assert.equal(formatShortcutKey("F5"), "F5");
});
