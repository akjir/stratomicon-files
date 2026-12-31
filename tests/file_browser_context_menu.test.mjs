// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createContextMenuController } from "../ui/views/file_browser_context_menu.js";
import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function makeEvent(type, extra = {}) {
    return {
        bubbles: false,
        defaultPrevented: false,
        preventDefault() {
            this.defaultPrevented = true;
        },
        stopPropagation() {},
        type,
        ...extra,
    };
}

test("createContextMenuController renders safe DOM items, submenus, shortcuts, and invokes selection callbacks", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    const selected = [];
    controller.show({ clientX: 120, clientY: 80 }, [
        {
            icon: "folder-plus",
            label: "<img src=x onerror=alert(1)>",
            onSelect: () => selected.push("xss"),
            shortcut: "Ctrl+Shift+N",
        },
        { type: "separator" },
        {
            checked: true,
            label: "Show hidden files",
            onSelect: () => selected.push("hidden"),
        },
        {
            disabled: true,
            label: "Disabled action",
            onSelect: () => selected.push("disabled"),
        },
        {
            children: [
                {
                    label: "Text editor",
                    onSelect: () => selected.push("open-with-editor"),
                },
            ],
            icon: "external",
            label: "Open with",
        },
    ]);

    assert.equal(controller.isOpen(), true);
    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot, "context menu root must mount inside document.body");
    assert.equal(controller.containsNode(menuRoot), true);
    assert.equal(menuRoot.querySelector("img") === null, true, "item labels must never parse HTML");

    const items = menuRoot.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]');
    assert.equal(items.length, 4);
    assert.equal(items[0].textContent.includes("<img src=x onerror=alert(1)>"), true);
    assert.equal(items[1].getAttribute("aria-checked"), "true");
    assert.equal(items[2].disabled, true);

    items[2].dispatchEvent(makeEvent("click", { bubbles: true, target: items[2] }));
    assert.deepEqual(selected, [], "disabled item must not invoke onSelect");
    assert.equal(controller.isOpen(), true);

    items[3].dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: items[3] }));
    const submenu = doc.body.querySelector('[data-sf-context-submenu="true"]');
    assert.ok(submenu, "hovering parent item opens cascading submenu");
    assert.equal(controller.containsNode(submenu), true);

    const subItem = submenu.querySelector('[role="menuitem"]');
    assert.ok(subItem);
    subItem.dispatchEvent(makeEvent("click", { bubbles: true, target: subItem }));
    assert.deepEqual(selected, ["open-with-editor"]);
    assert.equal(controller.isOpen(), false, "selecting submenu item closes menu");

    controller.dispose();
});

test("createContextMenuController supports keyboard navigation, Escape, outside click, and viewport clamping", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 240,
        innerWidth: 320,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    const selected = [];
    controller.show({ clientX: 310, clientY: 230 }, [
        { label: "First", onSelect: () => selected.push("first") },
        { disabled: true, label: "Skipped", onSelect: () => selected.push("skipped") },
        { label: "Third", onSelect: () => selected.push("third") },
    ]);

    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot);
    const parsedLeft = Number.parseFloat(menuRoot.style.left);
    const parsedTop = Number.parseFloat(menuRoot.style.top);
    assert.ok(parsedLeft >= 8 && parsedLeft < 310, `menu left ${parsedLeft} must clamp inside viewport`);
    assert.ok(parsedTop >= 8 && parsedTop < 230, `menu top ${parsedTop} must clamp inside viewport`);

    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowDown", target: menuRoot }));
    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowDown", target: menuRoot }));
    doc.dispatchEvent(makeEvent("keydown", { key: "Enter", target: menuRoot }));
    assert.deepEqual(selected, ["third"], "ArrowDown skips disabled items and Enter activates focused item");
    assert.equal(controller.isOpen(), false);

    controller.show({ clientX: 20, clientY: 20 }, [
        { label: "Dismissable", onSelect: () => selected.push("dismissed") },
    ]);
    assert.equal(controller.isOpen(), true);
    doc.dispatchEvent(makeEvent("keydown", { key: "Escape", target: doc.body }));
    assert.equal(controller.isOpen(), false);

    controller.show({ clientX: 20, clientY: 20 }, [
        { label: "Outside", onSelect: () => selected.push("outside") },
    ]);
    assert.equal(controller.isOpen(), true);
    const outsideNode = doc.createElement("div");
    doc.body.appendChild(outsideNode);
    doc.dispatchEvent(makeEvent("pointerdown", { bubbles: true, target: outsideNode }));
    assert.equal(controller.isOpen(), false);

    controller.dispose();
});

test("createContextMenuController recursively normalizes submenu children and drops empty normalized child arrays", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    const selected = [];
    const rawChildren = [
        null,
        "invalid",
        { type: "separator" },
        { type: "separator" },
        { label: "Editor", onSelect: () => selected.push("editor") },
        { type: "separator" },
        { type: "separator" },
        {
            children: [null, { type: "separator" }, { label: "" }],
            label: "Nested empty",
            onSelect: () => selected.push("nested-empty"),
        },
        { label: "" },
        { type: "separator" },
    ];
    const emptySubmenuChildren = [null, { type: "separator" }, { label: "" }, 42];
    const rawItems = [
        {
            children: /** @type {any} */ (rawChildren),
            label: "Open with",
        },
        {
            children: /** @type {any} */ (emptySubmenuChildren),
            label: "Empty submenu",
            onSelect: () => selected.push("empty-submenu"),
        },
    ];

    controller.show({ clientX: 40, clientY: 40 }, /** @type {any} */ (rawItems));
    assert.equal(rawChildren.length, 10, "normalization must not mutate caller children array");
    assert.equal(emptySubmenuChildren.length, 4, "normalization must not mutate empty caller children array");

    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot);
    const rootButtons = menuRoot.querySelectorAll('[role="menuitem"]');
    assert.equal(rootButtons.length, 2);
    assert.equal(rootButtons[0].getAttribute("aria-haspopup"), "menu");
    assert.equal(rootButtons[1].getAttribute("aria-haspopup"), null, "empty normalized children must drop submenu semantics");
    assert.equal(rootButtons[1].getAttribute("aria-expanded"), null);
    assert.equal(rootButtons[1].querySelector(".sf-context-menu-submenu-arrow") === null, true);

    rootButtons[0].dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: rootButtons[0] }));
    const submenu = doc.body.querySelector('[data-sf-context-submenu="true"]');
    assert.ok(submenu, "valid normalized children must open submenu");
    const subSeparators = submenu.querySelectorAll('[role="separator"]');
    assert.equal(subSeparators.length, 1, "leading, trailing, and duplicate submenu separators must collapse");
    const subButtons = submenu.querySelectorAll('[role="menuitem"]');
    assert.equal(subButtons.length, 2, "invalid submenu entries must be filtered out");
    assert.equal(subButtons[0].querySelector(".sf-context-menu-label")?.textContent, "Editor");
    assert.equal(subButtons[1].querySelector(".sf-context-menu-label")?.textContent, "Nested empty");
    assert.equal(
        subButtons[1].getAttribute("aria-haspopup"),
        null,
        "recursively normalized empty grandchild array must be dropped"
    );

    rootButtons[1].dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: rootButtons[1] }));
    assert.equal(
        doc.body.querySelector('[data-sf-context-submenu="true"]') === null,
        true,
        "hovering item whose children normalized to empty closes open submenu without reopening"
    );
    rootButtons[1].dispatchEvent(makeEvent("click", { bubbles: true, target: rootButtons[1] }));
    assert.deepEqual(selected, ["empty-submenu"]);
    assert.equal(controller.isOpen(), false);

    controller.dispose();
});

test("createContextMenuController manages focus across show, preventScroll fallback, submenu Escape, root Escape, outside click, and activation", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    const triggerButton = doc.createElement("button");
    doc.body.appendChild(triggerButton);
    let triggerFocusCalls = 0;
    const originalTriggerFocus = triggerButton.focus.bind(triggerButton);
    triggerButton.focus = (...args) => {
        triggerFocusCalls += 1;
        return originalTriggerFocus(...args);
    };

    const focusOptionsSeen = [];
    const originalCreateElement = doc.createElement.bind(doc);
    let failPreventScrollOnce = true;
    doc.createElement = (tagName) => {
        const element = originalCreateElement(tagName);
        if (String(tagName).toLowerCase() === "div") {
            const baseFocus = element.focus.bind(element);
            element.focus = (...args) => {
                focusOptionsSeen.push(args.length > 0 ? args[0] : null);
                if (failPreventScrollOnce && args.length > 0 && args[0]?.preventScroll) {
                    failPreventScrollOnce = false;
                    throw new TypeError("preventScroll unsupported");
                }
                return baseFocus(...args);
            };
        }
        return element;
    };

    triggerButton.focus();
    triggerFocusCalls = 0;
    const selected = [];
    controller.show({ clientX: 50, clientY: 50 }, [
        { label: "Rename", onSelect: () => selected.push("rename") },
        {
            children: [{ label: "Editor", onSelect: () => selected.push("editor") }],
            label: "Open with",
        },
    ]);

    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot);
    assert.ok(doc.activeElement === menuRoot, "show() must focus the mounted root menu element");
    assert.equal(focusOptionsSeen[0]?.preventScroll, true, "show() must attempt focus with preventScroll: true");
    assert.equal(focusOptionsSeen[1], null, "show() must fall back to plain focus() if preventScroll throws");

    const rootButtons = menuRoot.querySelectorAll('[role="menuitem"]');
    const openWithButton = rootButtons[1];
    const eventOrder = [];
    const originalSetAttr = openWithButton.setAttribute.bind(openWithButton);
    openWithButton.setAttribute = (name, value) => {
        if (name === "aria-expanded" && value === "false") {
            eventOrder.push("aria-expanded-false");
        }
        return originalSetAttr(name, value);
    };
    const originalOpenWithFocus = openWithButton.focus.bind(openWithButton);
    openWithButton.focus = (...args) => {
        eventOrder.push("focus-parent");
        return originalOpenWithFocus(...args);
    };

    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    const submenu = doc.body.querySelector('[data-sf-context-submenu="true"]');
    assert.ok(submenu);
    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowDown", target: submenu }));
    eventOrder.length = 0;

    // Escape closes submenu and focuses submenuButton BEFORE clearing submenuButton/aria-expanded.
    doc.dispatchEvent(makeEvent("keydown", { key: "Escape", target: submenu }));
    assert.equal(controller.isOpen(), true, "submenu Escape must keep root menu open");
    assert.equal(doc.body.querySelector('[data-sf-context-submenu="true"]') === null, true);
    assert.ok(doc.activeElement === openWithButton, "submenu Escape must focus parent submenu button");
    assert.deepEqual(
        eventOrder,
        ["focus-parent", "aria-expanded-false"],
        "submenu Escape must focus submenuButton before clearing submenu state"
    );
    assert.equal(triggerFocusCalls, 0, "submenu Escape must not restore pre-open trigger focus");

    // Root Escape closes menu and restores focus to connected pre-open element.
    doc.dispatchEvent(makeEvent("keydown", { key: "Escape", target: menuRoot }));
    assert.equal(controller.isOpen(), false);
    assert.ok(doc.activeElement === triggerButton, "root Escape must restore focus to connected pre-open element");
    assert.equal(triggerFocusCalls, 1);

    // Root Escape must NOT restore focus when pre-open element is disconnected.
    const detachedTrigger = doc.createElement("button");
    doc.body.appendChild(detachedTrigger);
    let detachedFocusCalls = 0;
    const originalDetachedFocus = detachedTrigger.focus.bind(detachedTrigger);
    detachedTrigger.focus = (...args) => {
        detachedFocusCalls += 1;
        return originalDetachedFocus(...args);
    };
    detachedTrigger.focus();
    detachedFocusCalls = 0;
    controller.show({ clientX: 40, clientY: 40 }, [{ label: "Copy", onSelect: () => {} }]);
    detachedTrigger.remove();
    doc.dispatchEvent(makeEvent("keydown", { key: "Escape", target: doc.body }));
    assert.equal(controller.isOpen(), false);
    assert.equal(detachedFocusCalls, 0, "root Escape must not restore focus to disconnected element");

    // Outside pointer click skips focus restore.
    triggerButton.focus();
    triggerFocusCalls = 0;
    controller.show({ clientX: 40, clientY: 40 }, [{ label: "Copy", onSelect: () => {} }]);
    const outsideNode = doc.createElement("div");
    doc.body.appendChild(outsideNode);
    doc.dispatchEvent(makeEvent("pointerdown", { bubbles: true, target: outsideNode }));
    assert.equal(controller.isOpen(), false);
    assert.equal(triggerFocusCalls, 0, "outside click must skip pre-open focus restore");

    // Menu item click activation skips focus restore.
    triggerButton.focus();
    triggerFocusCalls = 0;
    controller.show({ clientX: 40, clientY: 40 }, [
        { label: "Activate", onSelect: () => selected.push("activate-click") },
    ]);
    const clickMenu = doc.body.querySelector('[data-sf-context-menu="true"]');
    const clickItem = clickMenu?.querySelector('[role="menuitem"]') ?? null;
    assert.ok(clickItem);
    clickItem.dispatchEvent(makeEvent("click", { bubbles: true, target: clickItem }));
    assert.equal(controller.isOpen(), false);
    assert.equal(triggerFocusCalls, 0, "click activation must skip pre-open focus restore");

    // Keyboard Enter activation skips focus restore.
    triggerButton.focus();
    triggerFocusCalls = 0;
    controller.show({ clientX: 40, clientY: 40 }, [
        { label: "Activate key", onSelect: () => selected.push("activate-key") },
    ]);
    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowDown", target: doc.body }));
    doc.dispatchEvent(makeEvent("keydown", { key: "Enter", target: doc.body }));
    assert.equal(controller.isOpen(), false);
    assert.equal(triggerFocusCalls, 0, "keyboard activation must skip pre-open focus restore");
    assert.deepEqual(selected, ["activate-click", "activate-key"]);

    // Re-opening show() while already open preserves original pre-open focus target for root Escape.
    triggerButton.focus();
    triggerFocusCalls = 0;
    controller.show({ clientX: 40, clientY: 40 }, [{ label: "First menu", onSelect: () => {} }]);
    controller.show({ clientX: 80, clientY: 80 }, [{ label: "Second menu", onSelect: () => {} }]);
    doc.dispatchEvent(makeEvent("keydown", { key: "Escape", target: doc.body }));
    assert.equal(controller.isOpen(), false);
    assert.ok(doc.activeElement === triggerButton, "re-opened menu Escape must still restore original trigger focus");
    assert.equal(triggerFocusCalls, 1);

    // Window blur dismissal skips focus restore even when the host passes an Event argument.
    let blurListener = null;
    const blurGlobal = {
        addEventListener(eventName, handler) {
            if (eventName === "blur") {
                blurListener = handler;
            }
        },
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const blurController = createContextMenuController({
        documentObject: doc,
        globalObject: blurGlobal,
        ui: STRATOMICON_UI,
    });
    triggerButton.focus();
    triggerFocusCalls = 0;
    blurController.show({ clientX: 40, clientY: 40 }, [{ label: "Blur dismiss", onSelect: () => {} }]);
    assert.equal(typeof blurListener, "function");
    blurListener(makeEvent("blur"));
    assert.equal(blurController.isOpen(), false);
    assert.equal(triggerFocusCalls, 0, "window blur dismissal must not restore focus");

    blurController.dispose();
    controller.dispose();
});

test("createContextMenuController synchronizes hover/keyboard submenu state, closes submenu on disabled/non-submenu hover, and closes on Tab", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    const triggerButton = doc.createElement("button");
    doc.body.appendChild(triggerButton);
    let triggerFocusCalls = 0;
    const originalTriggerFocus = triggerButton.focus.bind(triggerButton);
    triggerButton.focus = (...args) => {
        triggerFocusCalls += 1;
        return originalTriggerFocus(...args);
    };
    triggerButton.focus();
    triggerFocusCalls = 0;

    const selected = [];
    controller.show({ clientX: 60, clientY: 60 }, [
        { label: "Open", onSelect: () => selected.push("open") },
        { disabled: true, label: "Disabled", onSelect: () => selected.push("disabled") },
        {
            children: [{ label: "Text editor", onSelect: () => selected.push("editor") }],
            label: "Open with",
        },
        { label: "Delete", onSelect: () => selected.push("delete") },
    ]);

    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot);
    const rootButtons = menuRoot.querySelectorAll('[role="menuitem"]');
    const openButton = rootButtons[0];
    const disabledButton = rootButtons[1];
    const openWithButton = rootButtons[2];
    const deleteButton = rootButtons[3];

    // Re-hovering already-open submenu parent must not rebuild the submenu DOM node.
    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    const firstSubmenu = doc.body.querySelector('[data-sf-context-submenu="true"]');
    assert.ok(firstSubmenu);
    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    const sameSubmenu = doc.body.querySelector('[data-sf-context-submenu="true"]');
    assert.ok(sameSubmenu === firstSubmenu, "hovering already-open submenu parent must reuse existing submenu");

    // Hovering synced focusedIndex to openWithButton so ArrowLeft + ArrowDown lands on Delete.
    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowLeft", target: firstSubmenu }));
    assert.equal(doc.body.querySelector('[data-sf-context-submenu="true"]') === null, true);
    assert.ok(doc.activeElement === openWithButton, "ArrowLeft returns focus to hovered submenu parent");
    doc.dispatchEvent(makeEvent("keydown", { key: "ArrowDown", target: menuRoot }));
    assert.ok(doc.activeElement === deleteButton, "focusedIndex synced on hover advances ArrowDown to next item");

    // Hovering a disabled root item closes an open submenu.
    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    assert.ok(doc.body.querySelector('[data-sf-context-submenu="true"]'));
    disabledButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: disabledButton }));
    assert.equal(
        doc.body.querySelector('[data-sf-context-submenu="true"]') === null,
        true,
        "hovering a disabled root item must close open submenu"
    );
    assert.equal(controller.isOpen(), true);

    // Hovering a non-submenu root item closes an open submenu.
    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    assert.ok(doc.body.querySelector('[data-sf-context-submenu="true"]'));
    openButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openButton }));
    assert.equal(
        doc.body.querySelector('[data-sf-context-submenu="true"]') === null,
        true,
        "hovering a non-submenu root item must close open submenu"
    );

    // Tab closes the context menu (including open submenu) without restoring pre-open focus.
    openWithButton.dispatchEvent(makeEvent("mouseenter", { bubbles: true, target: openWithButton }));
    assert.ok(doc.body.querySelector('[data-sf-context-submenu="true"]'));
    doc.dispatchEvent(makeEvent("keydown", { key: "Tab", target: menuRoot }));
    assert.equal(controller.isOpen(), false, "Tab must close the context menu");
    assert.equal(doc.body.querySelector('[data-sf-context-submenu="true"]') === null, true);
    assert.equal(triggerFocusCalls, 0, "Tab dismissal must not restore pre-open focus");

    controller.dispose();
});

test("createContextMenuController prevents native contextmenu on Shift+F10, ContextMenu key, and inside-menu contextmenu events", () => {
    const doc = new MockDocument();
    const globalObject = {
        addEventListener: () => {},
        innerHeight: 600,
        innerWidth: 800,
        removeEventListener: () => {},
    };
    const controller = createContextMenuController({
        documentObject: doc,
        globalObject,
        ui: STRATOMICON_UI,
    });

    controller.show({ clientX: 60, clientY: 60 }, [
        { label: "Open", onSelect: () => {} },
        {
            children: [{ label: "Editor", onSelect: () => {} }],
            label: "Open with",
        },
    ]);
    const menuRoot = doc.body.querySelector('[data-sf-context-menu="true"]');
    assert.ok(menuRoot !== null);

    assert.equal(
        doc.dispatchEvent(makeEvent("keydown", { key: "F10", shiftKey: true, target: menuRoot })),
        false,
        "Shift+F10 while menu is open must suppress native menu"
    );
    assert.equal(controller.isOpen(), true, "Shift+F10 while menu is open must keep menu open");

    assert.equal(
        doc.dispatchEvent(makeEvent("keydown", { key: "ContextMenu", target: menuRoot })),
        false,
        "ContextMenu key while menu is open must suppress native menu"
    );
    assert.equal(controller.isOpen(), true);

    assert.equal(
        doc.dispatchEvent(makeEvent("contextmenu", { bubbles: true, target: menuRoot })),
        false,
        "contextmenu inside open menu must suppress native menu"
    );
    assert.equal(controller.isOpen(), true);

    const outsideNode = doc.createElement("div");
    doc.body.appendChild(outsideNode);
    assert.equal(
        doc.dispatchEvent(makeEvent("contextmenu", { bubbles: true, target: outsideNode })),
        true,
        "contextmenu outside open menu must propagate so pane right-click can re-open on another item"
    );

    controller.dispose();
});

test("stratomicon-files.css enforces scrollable context menus, inspector stage flex lock, selected row hover, and search focus ring", () => {
    const css = fs.readFileSync(new URL("../ui/stratomicon-files.css", import.meta.url), "utf8");

    const contextMenuBlock = css.match(/\.sf-context-menu\s*\{[^}]*\}/);
    assert.ok(contextMenuBlock, ".sf-context-menu block must exist");
    assert.match(contextMenuBlock[0], /max-height\s*:\s*calc\(100vh\s*-\s*16px\)/);
    assert.match(contextMenuBlock[0], /overflow-y\s*:\s*auto/);

    const inspectorStageBlock = css.match(/\.sf-inspector-stage\s*\{[^}]*\}/);
    assert.ok(inspectorStageBlock, ".sf-inspector-stage block must exist");
    assert.match(inspectorStageBlock[0], /flex\s*:\s*0\s+0\s+auto/);

    assert.doesNotMatch(
        css,
        /\.sf-list-row:hover\s*\{/,
        ".sf-list-row:hover must not override selected row accent fill"
    );
    assert.match(css, /\.sf-list-row:hover:not\(\.sf-item-selected\)\s*\{/);

    const searchFocusBlock = css.match(/\.sf-search-bar:focus-within\s*\{[^}]*\}/);
    assert.ok(searchFocusBlock, ".sf-search-bar:focus-within focus indicator must exist");
    assert.match(searchFocusBlock[0], /var\(--accent/);

    for (const selector of [
        ".sf-list-row",
        ".sf-pathbar",
        ".sf-breadcrumbs",
        ".sf-status-bar",
        ".sf-inspector-stage",
    ]) {
        const escaped = selector.replace(/\./g, "\\.");
        const block = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
        assert.ok(block, `${selector} block must exist`);
        assert.match(block[0], /contain\s*:\s*layout\s+style/, `${selector} must declare contain: layout style`);
    }
    const gridTileBlock = css.match(/\.sf-grid-tile\s*\{[^}]*\}/);
    assert.ok(gridTileBlock, ".sf-grid-tile block must exist");
    assert.match(gridTileBlock[0], /contain\s*:\s*layout\s+style\s+paint/);
    assert.doesNotMatch(css, /^\.sf-ui-icon\s*\{/m, "verbatim .sf-ui-icon duplicate of .skit-icon must be pruned");
    assert.doesNotMatch(css, /^\.sf-icon-btn-active\s*\{/m, "redundant .sf-icon-btn-active override must be pruned");
});
