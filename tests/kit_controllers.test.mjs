// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { createElement, createKbdBadge, createSvgIcon, isEditableTarget } from "../ui/kit/dom_helpers.js";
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
