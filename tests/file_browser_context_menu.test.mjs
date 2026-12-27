// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { createContextMenuController } from "../ui/file_browser_context_menu.js";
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
    assert.equal(menuRoot.querySelector("img"), null, "item labels must never parse HTML");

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
