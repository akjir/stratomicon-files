// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM in-iframe floating context menu with cascading submenu, keyboard navigation,
 * viewport clamping, and shortcut-suspension state for `stratomicon-files`.
 */

import { getExplorerStyleScope, resolveEventElement } from "../domain/file_browser_ui_helpers.js";
import { createUiIcon } from "./file_icons.js";

const DEFAULT_ESTIMATED_ITEM_HEIGHT = 28;
const DEFAULT_ESTIMATED_MENU_WIDTH = 220;
const DEFAULT_ESTIMATED_SEPARATOR_HEIGHT = 9;
const MAX_MENU_NESTING_DEPTH = 8;
const VIEWPORT_PADDING_PX = 8;

/**
 * Creates a reusable in-iframe context menu controller bound to `documentObject`.
 * @param {{
 *   documentObject: Document,
 *   globalObject?: Record<string, any>,
 *   ui: Readonly<StratomiconUiApi>,
 * }} options Context menu controller dependencies.
 * @returns {ExplorerContextMenuController}
 */
export function createContextMenuController(options) {
    const { documentObject, globalObject = globalThis, ui } = options;
    const scope = getExplorerStyleScope(ui);
    /** @type {MenuRuntimeState} */
    const runtime = {
        activeController: null,
        disposed: false,
        focusedIndex: -1,
        itemButtons: [],
        items: [],
        menuElement: null,
        restoreFocusElement: null,
        submenuButton: null,
        submenuElement: null,
        submenuFocusedIndex: -1,
        submenuItemButtons: [],
        submenuItems: [],
    };

    const closeSubmenu = (restoreParentFocus = false) => {
        const parentButton = runtime.submenuButton;
        if (restoreParentFocus === true && parentButton) {
            focusElementSafely(parentButton);
        }
        if (runtime.submenuElement) {
            runtime.submenuElement.remove();
            runtime.submenuElement = null;
        }
        if (runtime.submenuButton) {
            runtime.submenuButton.setAttribute("aria-expanded", "false");
            runtime.submenuButton = null;
        }
        runtime.submenuFocusedIndex = -1;
        runtime.submenuItemButtons = [];
        runtime.submenuItems = [];
    };

    const close = (restoreFocus = false) => {
        const elementToRestore = restoreFocus === true ? runtime.restoreFocusElement : null;
        runtime.restoreFocusElement = null;
        closeSubmenu(false);
        if (runtime.activeController) {
            runtime.activeController.abort();
            runtime.activeController = null;
        }
        if (runtime.menuElement) {
            runtime.menuElement.remove();
            runtime.menuElement = null;
        }
        runtime.focusedIndex = -1;
        runtime.itemButtons = [];
        runtime.items = [];
        if (elementToRestore && isElementConnected(elementToRestore, documentObject)) {
            focusElementSafely(elementToRestore);
        }
    };

    const openSubmenuForItem = (parentButton, children) => {
        if (runtime.disposed || !runtime.menuElement) {
            closeSubmenu(false);
            return;
        }
        if (runtime.submenuButton === parentButton && runtime.submenuElement) {
            const parentIndex = runtime.itemButtons.indexOf(parentButton);
            if (parentIndex >= 0) {
                runtime.focusedIndex = parentIndex;
            }
            return;
        }
        closeSubmenu(false);
        if (!Array.isArray(children) || children.length === 0) {
            return;
        }
        const normalizedChildren = normalizeMenuItems(children);
        if (normalizedChildren.length === 0) {
            return;
        }
        const hostBody = documentObject.body ?? documentObject.documentElement;
        if (!hostBody) {
            return;
        }
        const built = buildMenuSurface(documentObject, ui, scope, normalizedChildren, true, {
            onActivate: (item) => {
                close(false);
                item.onSelect?.();
            },
            onHoverSubmenu: null,
        });
        hostBody.appendChild(built.element);
        positionSubmenuElement(built.element, parentButton, runtime.menuElement, normalizedChildren, ui, globalObject);
        parentButton.setAttribute("aria-expanded", "true");
        runtime.submenuButton = parentButton;
        runtime.submenuElement = built.element;
        runtime.submenuItemButtons = built.buttons;
        runtime.submenuItems = built.actionableItems;
        runtime.submenuFocusedIndex = -1;
        const parentIndex = runtime.itemButtons.indexOf(parentButton);
        if (parentIndex >= 0) {
            runtime.focusedIndex = parentIndex;
        }
    };

    const show = (anchorOrEvent, rawItems) => {
        const currentActiveElement = documentObject?.activeElement ?? null;
        const preOpenFocusElement = isNodeInsideMenus(runtime, currentActiveElement)
            ? runtime.restoreFocusElement
            : isFocusableElement(currentActiveElement)
                ? /** @type {HTMLElement} */ (currentActiveElement)
                : null;
        close(false);
        if (runtime.disposed || !Array.isArray(rawItems)) {
            return;
        }
        const normalizedItems = normalizeMenuItems(rawItems);
        if (normalizedItems.length === 0) {
            return;
        }
        const hostBody = documentObject.body ?? documentObject.documentElement;
        if (!hostBody) {
            return;
        }
        const activeController = new AbortController();
        runtime.activeController = activeController;
        runtime.restoreFocusElement = preOpenFocusElement;
        const built = buildMenuSurface(documentObject, ui, scope, normalizedItems, false, {
            onActivate: (item, buttonElement) => {
                if (Array.isArray(item.children) && item.children.length > 0) {
                    openSubmenuForItem(buttonElement, item.children);
                    return;
                }
                close(false);
                item.onSelect?.();
            },
            onHoverSubmenu: (item, buttonElement) => {
                if (!item.disabled && Array.isArray(item.children) && item.children.length > 0) {
                    openSubmenuForItem(buttonElement, item.children);
                } else {
                    closeSubmenu(false);
                }
            },
        });
        hostBody.appendChild(built.element);
        const point = resolveMenuAnchorPoint(anchorOrEvent, ui);
        positionMenuElement(built.element, point.x, point.y, normalizedItems, ui, globalObject);
        runtime.menuElement = built.element;
        runtime.itemButtons = built.buttons;
        runtime.items = built.actionableItems;
        runtime.focusedIndex = -1;
        focusElementSafely(built.element);

        attachMenuDismissListeners({
            close,
            closeSubmenu,
            containsNode: (node) => isNodeInsideMenus(runtime, node),
            documentObject,
            globalObject,
            openSubmenuForItem,
            runtime,
            signal: activeController.signal,
        });
    };

    return {
        close: () => close(false),
        containsNode: (node) => isNodeInsideMenus(runtime, node),
        dispose() {
            runtime.disposed = true;
            close(false);
        },
        isOpen: () => runtime.menuElement !== null,
        show,
    };
}

/**
 * Attaches keyboard, pointer-outside, blur, and resize listeners for one active menu session.
 * @param {{
 *   close: (restoreFocus?: boolean) => void,
 *   closeSubmenu: (restoreParentFocus?: boolean) => void,
 *   containsNode: (node: Node | null | undefined) => boolean,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   openSubmenuForItem: (button: HTMLButtonElement, children: Array<ContextMenuItem>) => void,
 *   runtime: MenuRuntimeState,
 *   signal: AbortSignal,
 * }} deps Active menu session dependencies.
 */
function attachMenuDismissListeners(deps) {
    const { close, closeSubmenu, containsNode, documentObject, globalObject, openSubmenuForItem, runtime, signal } =
        deps;
    const handleDismiss = () => {
        close(false);
    };
    const handlePointerOutside = (event) => {
        const target = resolveEventElement(event?.target ?? null);
        if (!containsNode(target)) {
            close(false);
        }
    };
    const handleContextMenuInside = (event) => {
        const target = resolveEventElement(event?.target ?? null);
        if (containsNode(target)) {
            event.preventDefault?.();
            event.stopPropagation?.();
        }
    };
    const handleKeyDown = (event) => {
        handleMenuKeyDown(event, runtime, { close, closeSubmenu, openSubmenuForItem });
    };
    documentObject.addEventListener("pointerdown", handlePointerOutside, { capture: true, signal });
    documentObject.addEventListener("mousedown", handlePointerOutside, { capture: true, signal });
    documentObject.addEventListener("contextmenu", handleContextMenuInside, { capture: true, signal });
    documentObject.addEventListener("keydown", handleKeyDown, { capture: true, signal });
    if (typeof globalObject?.addEventListener === "function") {
        globalObject.addEventListener("blur", handleDismiss, { signal });
        globalObject.addEventListener("resize", handleDismiss, { signal });
    }
}

/**
 * Builds one safe-DOM context menu button element for a non-separator item.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin style scope.
 * @param {Extract<ContextMenuItem, { label: string }>} item Menu item descriptor.
 * @param {{
 *   onActivate: (item: Extract<ContextMenuItem, { label: string }>, button: HTMLButtonElement) => void,
 *   onHoverSubmenu: ((item: Extract<ContextMenuItem, { label: string }>, button: HTMLButtonElement) => void) | null,
 * }} handlers Interaction handlers.
 * @returns {HTMLButtonElement}
 */
function buildMenuItemButton(documentObject, ui, scope, item, handlers) {
    const hasSubmenu = Array.isArray(item.children) && item.children.length > 0;
    const isCheckable = typeof item.checked === "boolean";
    const attrs = {
        role: isCheckable ? "menuitemcheckbox" : "menuitem",
        tabindex: "-1",
    };
    if (isCheckable) {
        attrs["aria-checked"] = String(item.checked);
    }
    if (hasSubmenu) {
        attrs["aria-expanded"] = "false";
        attrs["aria-haspopup"] = "menu";
    }
    const className = ui.dom.composeClasses(
        scope.className("context-menu-item"),
        item.danger && scope.className("context-menu-item-danger"),
        item.disabled && scope.className("context-menu-item-disabled")
    );
    const button = /** @type {HTMLButtonElement} */ (
        ui.dom.createElement(documentObject, "button", {
            attrs,
            className,
            disabled: Boolean(item.disabled),
            type: "button",
        })
    );
    const iconSlot = ui.dom.createElement(documentObject, "span", {
        attrs: { "aria-hidden": "true" },
        className: scope.className("context-menu-icon"),
    });
    if (isCheckable && item.checked) {
        iconSlot.appendChild(createUiIcon(documentObject, ui.dom, "check"));
    } else if (typeof item.icon === "string" && item.icon.length > 0) {
        iconSlot.appendChild(createUiIcon(documentObject, ui.dom, item.icon));
    }
    const labelNode = ui.dom.createElement(documentObject, "span", {
        className: scope.className("context-menu-label"),
        textContent: item.label,
    });
    button.append(iconSlot, labelNode);
    if (hasSubmenu) {
        const chevron = ui.dom.createElement(documentObject, "span", {
            attrs: { "aria-hidden": "true" },
            className: scope.className("context-menu-submenu-arrow"),
            children: [createUiIcon(documentObject, ui.dom, "chevron-right")],
        });
        button.appendChild(chevron);
    } else if (typeof item.shortcut === "string" && item.shortcut.length > 0) {
        button.appendChild(
            ui.dom.createElement(documentObject, "span", {
                className: scope.className("context-menu-shortcut"),
                textContent: item.shortcut,
            })
        );
    }
    button.addEventListener("click", (event) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        if (!item.disabled) {
            handlers.onActivate(item, button);
        }
    });
    if (handlers.onHoverSubmenu) {
        button.addEventListener("mouseenter", () => {
            handlers.onHoverSubmenu?.(item, button);
        });
    }
    return button;
}

/**
 * Builds the floating menu or submenu container element and collects actionable button references.
 * @param {Document} documentObject DOM document factory.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @param {Readonly<UiStyleScope>} scope Plugin style scope.
 * @param {Array<ContextMenuItem>} items Normalized items.
 * @param {boolean} isSubmenu True when building a cascading submenu.
 * @param {{
 *   onActivate: (item: Extract<ContextMenuItem, { label: string }>, button: HTMLButtonElement) => void,
 *   onHoverSubmenu: ((item: Extract<ContextMenuItem, { label: string }>, button: HTMLButtonElement) => void) | null,
 * }} handlers Interaction handlers.
 * @returns {{
 *   actionableItems: Array<Extract<ContextMenuItem, { label: string }>>,
 *   buttons: Array<HTMLButtonElement>,
 *   element: HTMLElement,
 * }}
 */
function buildMenuSurface(documentObject, ui, scope, items, isSubmenu, handlers) {
    const element = ui.dom.createElement(documentObject, "div", {
        attrs: {
            [isSubmenu ? "data-sf-context-submenu" : "data-sf-context-menu"]: "true",
            role: "menu",
            tabindex: "-1",
        },
        className: isSubmenu
            ? ui.dom.composeClasses(scope.className("context-menu"), scope.className("context-submenu"))
            : scope.className("context-menu"),
    });
    /** @type {Array<HTMLButtonElement>} */
    const buttons = [];
    /** @type {Array<Extract<ContextMenuItem, { label: string }>>} */
    const actionableItems = [];
    const fragment = documentObject.createDocumentFragment();
    for (const item of items) {
        if (item.type === "separator") {
            fragment.appendChild(
                ui.dom.createElement(documentObject, "div", {
                    attrs: { role: "separator" },
                    className: scope.className("context-menu-separator"),
                })
            );
            continue;
        }
        const button = buildMenuItemButton(documentObject, ui, scope, item, handlers);
        buttons.push(button);
        actionableItems.push(item);
        fragment.appendChild(button);
    }
    element.appendChild(fragment);
    return { actionableItems, buttons, element };
}

/**
 * Estimates menu dimensions when DOM layout rects report zero (such as headless test DOMs).
 * @param {HTMLElement} element Mounted menu element.
 * @param {Array<ContextMenuItem>} items Menu item list.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @returns {{ height: number, width: number }}
 */
function estimateMenuDimensions(element, items, ui) {
    const rect = ui.dom.readBoundingRect(element);
    if (rect && rect.width > 0 && rect.height > 0) {
        return { height: rect.height, width: rect.width };
    }
    let estimatedHeight = 12;
    for (const item of items) {
        estimatedHeight +=
            item.type === "separator" ? DEFAULT_ESTIMATED_SEPARATOR_HEIGHT : DEFAULT_ESTIMATED_ITEM_HEIGHT;
    }
    return { height: estimatedHeight, width: DEFAULT_ESTIMATED_MENU_WIDTH };
}

/**
 * Moves focus to the next enabled menu button in `direction` (`1` or `-1`).
 * @param {Array<HTMLButtonElement>} buttons Menu item buttons.
 * @param {number} currentIndex Current focused index (`-1` when unfocused).
 * @param {-1 | 1} direction Step direction.
 * @returns {number}
 */
function findNextEnabledButtonIndex(buttons, currentIndex, direction) {
    if (buttons.length === 0) {
        return -1;
    }
    const startIndex = currentIndex < 0 ? (direction > 0 ? -1 : 0) : currentIndex;
    for (let step = 1; step <= buttons.length; step += 1) {
        const candidate = (startIndex + direction * step + buttons.length) % buttons.length;
        if (!buttons[candidate].disabled) {
            return candidate;
        }
    }
    return -1;
}

/**
 * Focuses `element` without scrolling when supported, falling back to plain `.focus()`.
 * @param {HTMLElement | null | undefined} element Target focusable element.
 */
function focusElementSafely(element) {
    if (!isFocusableElement(element)) {
        return;
    }
    try {
        element.focus({ preventScroll: true });
    } catch {
        try {
            element.focus();
        } catch {
            // Ignore focus failures on detached or non-focusable host elements.
        }
    }
}

/**
 * Focuses one button inside the active menu or submenu and updates highlight state.
 * @param {Array<HTMLButtonElement>} buttons Candidate buttons.
 * @param {number} index Target index.
 */
function focusMenuButtonAt(buttons, index) {
    if (index < 0 || index >= buttons.length) {
        return;
    }
    buttons[index].focus?.();
}

/**
 * Handles keyboard navigation and activation while a context menu or submenu is open.
 * @param {KeyboardEvent} event Keyboard event.
 * @param {MenuRuntimeState} runtime Mutable menu runtime state.
 * @param {{
 *   close: (restoreFocus?: boolean) => void,
 *   closeSubmenu: (restoreParentFocus?: boolean) => void,
 *   openSubmenuForItem: (button: HTMLButtonElement, children: Array<ContextMenuItem>) => void,
 * }} actions Menu actions.
 */
function handleMenuKeyDown(event, runtime, actions) {
    const key = typeof event?.key === "string" ? event.key : "";
    if (key === "Escape") {
        event.preventDefault?.();
        event.stopPropagation?.();
        if (runtime.submenuElement) {
            actions.closeSubmenu(true);
        } else {
            actions.close(true);
        }
        return;
    }
    if (key === "Tab") {
        actions.close(false);
        return;
    }
    const lowerKey = key.toLowerCase();
    if (
        lowerKey === "contextmenu" ||
        (lowerKey === "f10" && Boolean(event?.shiftKey) && !event?.ctrlKey && !event?.metaKey && !event?.altKey)
    ) {
        event.preventDefault?.();
        event.stopPropagation?.();
        return;
    }
    const inSubmenu = runtime.submenuElement !== null;
    const buttons = inSubmenu ? runtime.submenuItemButtons : runtime.itemButtons;
    const items = inSubmenu ? runtime.submenuItems : runtime.items;
    const currentIndex = inSubmenu ? runtime.submenuFocusedIndex : runtime.focusedIndex;
    if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault?.();
        event.stopPropagation?.();
        const nextIndex = findNextEnabledButtonIndex(buttons, currentIndex, key === "ArrowDown" ? 1 : -1);
        if (inSubmenu) {
            runtime.submenuFocusedIndex = nextIndex;
        } else {
            runtime.focusedIndex = nextIndex;
        }
        focusMenuButtonAt(buttons, nextIndex);
        return;
    }
    if (key === "Home" || key === "End") {
        event.preventDefault?.();
        event.stopPropagation?.();
        const nextIndex = findNextEnabledButtonIndex(buttons, key === "Home" ? -1 : 0, key === "Home" ? 1 : -1);
        if (inSubmenu) {
            runtime.submenuFocusedIndex = nextIndex;
        } else {
            runtime.focusedIndex = nextIndex;
        }
        focusMenuButtonAt(buttons, nextIndex);
        return;
    }
    if (key === "ArrowRight" && !inSubmenu && currentIndex >= 0) {
        const item = items[currentIndex];
        if (item && Array.isArray(item.children) && item.children.length > 0 && !item.disabled) {
            event.preventDefault?.();
            event.stopPropagation?.();
            actions.openSubmenuForItem(buttons[currentIndex], item.children);
            runtime.submenuFocusedIndex = findNextEnabledButtonIndex(runtime.submenuItemButtons, -1, 1);
            focusMenuButtonAt(runtime.submenuItemButtons, runtime.submenuFocusedIndex);
        }
        return;
    }
    if (key === "ArrowLeft" && inSubmenu) {
        event.preventDefault?.();
        event.stopPropagation?.();
        actions.closeSubmenu(true);
        return;
    }
    if ((key === "Enter" || key === " ") && currentIndex >= 0) {
        const item = items[currentIndex];
        if (item && !item.disabled) {
            event.preventDefault?.();
            event.stopPropagation?.();
            if (!inSubmenu && Array.isArray(item.children) && item.children.length > 0) {
                actions.openSubmenuForItem(buttons[currentIndex], item.children);
                runtime.submenuFocusedIndex = findNextEnabledButtonIndex(runtime.submenuItemButtons, -1, 1);
                focusMenuButtonAt(runtime.submenuItemButtons, runtime.submenuFocusedIndex);
                return;
            }
            actions.close(false);
            item.onSelect?.();
        }
    }
}

/**
 * Returns true when `element` is focusable and still connected to `documentObject`.
 * @param {HTMLElement | null | undefined} element Candidate focus target.
 * @param {Document} documentObject Active document.
 * @returns {boolean}
 */
function isElementConnected(element, documentObject) {
    if (!isFocusableElement(element)) {
        return false;
    }
    if (typeof element.isConnected === "boolean") {
        return element.isConnected;
    }
    if (typeof documentObject?.contains === "function") {
        return documentObject.contains(element);
    }
    if (typeof documentObject?.documentElement?.contains === "function") {
        return documentObject.documentElement.contains(element);
    }
    return true;
}

/**
 * Returns true when `candidate` is an element node exposing a `.focus()` method.
 * @param {unknown} candidate Candidate active element.
 * @returns {candidate is HTMLElement}
 */
function isFocusableElement(candidate) {
    if (!candidate || typeof candidate !== "object") {
        return false;
    }
    const element = /** @type {Record<string, any>} */ (candidate);
    return element.nodeType === 1 && typeof element.focus === "function";
}

/**
 * Returns true when `node` lies inside the open root menu or submenu.
 * @param {MenuRuntimeState} runtime Menu runtime state.
 * @param {Node | null | undefined} node Candidate DOM node.
 * @returns {boolean}
 */
function isNodeInsideMenus(runtime, node) {
    if (!node) {
        return false;
    }
    if (runtime.menuElement && (runtime.menuElement === node || runtime.menuElement.contains?.(node))) {
        return true;
    }
    return Boolean(
        runtime.submenuElement && (runtime.submenuElement === node || runtime.submenuElement.contains?.(node))
    );
}

/**
 * Filters invalid entries, trims leading/trailing/duplicate separators, and recursively normalizes submenu children.
 * @param {Array<ContextMenuItem>} rawItems Raw item descriptors.
 * @param {number} [depth] Current submenu nesting depth.
 * @returns {Array<ContextMenuItem>}
 */
function normalizeMenuItems(rawItems, depth = 0) {
    if (!Array.isArray(rawItems)) {
        return [];
    }
    /** @type {Array<ContextMenuItem>} */
    const normalized = [];
    for (const rawItem of rawItems) {
        if (!rawItem || typeof rawItem !== "object") {
            continue;
        }
        if (rawItem.type === "separator") {
            if (normalized.length > 0 && normalized[normalized.length - 1].type !== "separator") {
                normalized.push({ type: "separator" });
            }
            continue;
        }
        if (typeof rawItem.label === "string" && rawItem.label.length > 0) {
            if (rawItem.children !== undefined) {
                const normalizedChildren =
                    depth < MAX_MENU_NESTING_DEPTH && Array.isArray(rawItem.children)
                        ? normalizeMenuItems(rawItem.children, depth + 1)
                        : [];
                const cloned = { ...rawItem };
                if (normalizedChildren.length > 0) {
                    cloned.children = normalizedChildren;
                } else {
                    delete cloned.children;
                }
                normalized.push(cloned);
            } else {
                normalized.push(rawItem);
            }
        }
    }
    while (normalized.length > 0 && normalized[normalized.length - 1].type === "separator") {
        normalized.pop();
    }
    return normalized;
}

/**
 * Positions the root context menu clamped inside the active iframe viewport.
 * @param {HTMLElement} element Mounted root menu element.
 * @param {number} desiredX Desired horizontal coordinate.
 * @param {number} desiredY Desired vertical coordinate.
 * @param {Array<ContextMenuItem>} items Menu items.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @param {Record<string, any>} globalObject Active window/global object.
 */
function positionMenuElement(element, desiredX, desiredY, items, ui, globalObject) {
    const viewport = readViewportBounds(globalObject);
    const size = estimateMenuDimensions(element, items, ui);
    const maxLeft = Math.max(VIEWPORT_PADDING_PX, viewport.width - size.width - VIEWPORT_PADDING_PX);
    const maxTop = Math.max(VIEWPORT_PADDING_PX, viewport.height - size.height - VIEWPORT_PADDING_PX);
    const left = Math.max(VIEWPORT_PADDING_PX, Math.min(maxLeft, Math.round(desiredX)));
    const top = Math.max(VIEWPORT_PADDING_PX, Math.min(maxTop, Math.round(desiredY)));
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
}

/**
 * Positions a cascading submenu adjacent to its parent item, flipping horizontally when constrained.
 * @param {HTMLElement} submenuElement Mounted submenu element.
 * @param {HTMLButtonElement} parentButton Triggering parent item button.
 * @param {HTMLElement} rootMenuElement Parent root menu element.
 * @param {Array<ContextMenuItem>} children Submenu items.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @param {Record<string, any>} globalObject Active window/global object.
 */
function positionSubmenuElement(submenuElement, parentButton, rootMenuElement, children, ui, globalObject) {
    const viewport = readViewportBounds(globalObject);
    const submenuSize = estimateMenuDimensions(submenuElement, children, ui);
    const parentRect = ui.dom.readBoundingRect(parentButton);
    const menuRect = ui.dom.readBoundingRect(rootMenuElement);
    const anchorRight =
        (parentRect && parentRect.right > 0 ? parentRect.right : null) ??
        (menuRect && menuRect.right > 0 ? menuRect.right : Number.parseFloat(rootMenuElement.style.left || "8") + DEFAULT_ESTIMATED_MENU_WIDTH);
    const anchorLeft =
        (parentRect && parentRect.left > 0 ? parentRect.left : null) ??
        (menuRect && menuRect.left > 0 ? menuRect.left : Number.parseFloat(rootMenuElement.style.left || "8"));
    const anchorTop =
        (parentRect && parentRect.top > 0 ? parentRect.top : null) ??
        (menuRect && menuRect.top > 0 ? menuRect.top : Number.parseFloat(rootMenuElement.style.top || "8"));
    const fitsRight = anchorRight + submenuSize.width + VIEWPORT_PADDING_PX <= viewport.width;
    const rawLeft = fitsRight ? anchorRight - 2 : anchorLeft - submenuSize.width + 2;
    const maxLeft = Math.max(VIEWPORT_PADDING_PX, viewport.width - submenuSize.width - VIEWPORT_PADDING_PX);
    const maxTop = Math.max(VIEWPORT_PADDING_PX, viewport.height - submenuSize.height - VIEWPORT_PADDING_PX);
    submenuElement.style.left = `${Math.max(VIEWPORT_PADDING_PX, Math.min(maxLeft, Math.round(rawLeft)))}px`;
    submenuElement.style.top = `${Math.max(VIEWPORT_PADDING_PX, Math.min(maxTop, Math.round(anchorTop)))}px`;
}

/**
 * Reads current iframe viewport dimensions with safe non-zero fallbacks for headless tests.
 * @param {Record<string, any>} globalObject Active window/global object.
 * @returns {{ height: number, width: number }}
 */
function readViewportBounds(globalObject) {
    const width =
        typeof globalObject?.innerWidth === "number" && Number.isFinite(globalObject.innerWidth) && globalObject.innerWidth > 0
            ? globalObject.innerWidth
            : 800;
    const height =
        typeof globalObject?.innerHeight === "number" && Number.isFinite(globalObject.innerHeight) && globalObject.innerHeight > 0
            ? globalObject.innerHeight
            : 600;
    return { height, width };
}

/**
 * Extracts anchor coordinates from a pointer/mouse event, coordinate object, or DOM element.
 * @param {unknown} anchorOrEvent MouseEvent, `{ clientX, clientY }`, or Element.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided UI namespace.
 * @returns {{ x: number, y: number }}
 */
function resolveMenuAnchorPoint(anchorOrEvent, ui) {
    if (anchorOrEvent && typeof anchorOrEvent === "object") {
        const candidate = /** @type {Record<string, any>} */ (anchorOrEvent);
        if (Number.isFinite(candidate.clientX) && Number.isFinite(candidate.clientY)) {
            return { x: candidate.clientX, y: candidate.clientY };
        }
        if (typeof candidate.getBoundingClientRect === "function") {
            const rect = ui.dom.readBoundingRect(/** @type {Element} */ (anchorOrEvent));
            if (rect) {
                return { x: rect.left, y: rect.bottom };
            }
        }
    }
    return { x: VIEWPORT_PADDING_PX, y: VIEWPORT_PADDING_PX };
}

/**
 * @typedef {{
 *   close: () => void,
 *   containsNode: (node: Node | null | undefined) => boolean,
 *   dispose: () => void,
 *   isOpen: () => boolean,
 *   show: (anchorOrEvent: unknown, items: Array<ContextMenuItem>) => void,
 * }} ExplorerContextMenuController
 */

/**
 * @typedef {{
 *   activeController: AbortController | null,
 *   disposed: boolean,
 *   focusedIndex: number,
 *   itemButtons: Array<HTMLButtonElement>,
 *   items: Array<Extract<ContextMenuItem, { label: string }>>,
 *   menuElement: HTMLElement | null,
 *   restoreFocusElement: HTMLElement | null,
 *   submenuButton: HTMLButtonElement | null,
 *   submenuElement: HTMLElement | null,
 *   submenuFocusedIndex: number,
 *   submenuItemButtons: Array<HTMLButtonElement>,
 *   submenuItems: Array<Extract<ContextMenuItem, { label: string }>>,
 * }} MenuRuntimeState
 */
