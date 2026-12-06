// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified Dialog, Prompt, Confirm, Anchored Popover, and Keyboard Shortcuts overlay service.
 * Delegates to Stratomicon Shell API primitives when available and provides a safe-DOM fallback
 * tracked by `isModalOpen()` and cleaned up deterministically on `dispose()`.
 */

import { clampNumber, createElement, createKbdBadge, readBoundingRect } from "./dom_helpers.js";

const POPOVER_MARGIN_PX = 8;
const POPOVER_ESTIMATED_WIDTH_PX = 220;
const POPOVER_ESTIMATED_HEIGHT_PX = 210;

/**
 * Creates a leak-free overlay controller for dialogs, prompts, confirmations, and popovers.
 * @param {{
 *   documentObject: Document,
 *   globalObject?: Record<string, any>,
 *   shell: Partial<ShellPluginApi>,
 * }} options Overlay controller dependencies.
 * @returns {OverlayService}
 */
export function createOverlayService(options) {
    const { documentObject, shell } = options;
    const globalObject = options.globalObject ?? globalThis;

    /** @type {Set<() => void>} */
    const activeModalClosers = new Set();
    /** @type {(() => void) | null} */
    let activePopoverClose = null;

    const closeActivePopover = () => {
        if (activePopoverClose !== null) {
            const closer = activePopoverClose;
            activePopoverClose = null;
            closer();
        }
    };

    const closeAllModals = () => {
        for (const closer of [...activeModalClosers]) {
            closer();
        }
        activeModalClosers.clear();
    };

    const openLocalModal = (dialogElement, onEscape) => {
        closeActivePopover();
        const modalController = new AbortController();
        const backdrop = createElement(documentObject, "div", {
            attrs: { "aria-modal": "true", role: "dialog" },
            className: "skit-modal-backdrop",
        });
        backdrop.appendChild(dialogElement);
        if (documentObject.body) {
            documentObject.body.appendChild(backdrop);
        }

        let closed = false;
        const close = () => {
            if (closed) {
                return;
            }
            closed = true;
            modalController.abort();
            activeModalClosers.delete(close);
            if (backdrop.parentNode) {
                backdrop.parentNode.removeChild(backdrop);
            }
        };

        backdrop.addEventListener(
            "mousedown",
            (event) => {
                if (event.target === backdrop) {
                    close();
                    onEscape?.();
                }
            },
            { signal: modalController.signal }
        );
        documentObject.addEventListener(
            "keydown",
            (event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                    onEscape?.();
                }
            },
            { capture: true, signal: modalController.signal }
        );

        activeModalClosers.add(close);
        return close;
    };

    const prompt = (spec) => {
        if (typeof shell.showPrompt === "function") {
            return shell.showPrompt(spec);
        }
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) {
                    return;
                }
                settled = true;
                resolve(value);
            };
            const refs = buildPromptDialog(documentObject, spec);
            const close = openLocalModal(refs.dialog, () => finish(null));

            const submit = () => {
                const candidate = refs.input.value.trim();
                const errorText = typeof spec.validate === "function" ? spec.validate(candidate) : null;
                if (errorText) {
                    refs.errorNode.textContent = errorText;
                    refs.errorNode.hidden = false;
                    refs.input.focus();
                    return;
                }
                close();
                finish(candidate);
            };

            refs.cancelButton.addEventListener("click", () => {
                close();
                finish(null);
            });
            refs.confirmButton.addEventListener("click", submit);
            refs.input.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    submit();
                }
            });

            refs.input.focus();
            selectInputStemOrAll(refs.input, Boolean(spec.selectStem));
        });
    };

    const confirm = (spec) => {
        if (typeof shell.showConfirm === "function") {
            return shell.showConfirm(spec);
        }
        return new Promise((resolve) => {
            let settled = false;
            const finish = (accepted) => {
                if (settled) {
                    return;
                }
                settled = true;
                resolve(accepted);
            };
            const refs = buildConfirmDialog(documentObject, spec);
            const close = openLocalModal(refs.dialog, () => finish(false));

            refs.cancelButton.addEventListener("click", () => {
                close();
                finish(false);
            });
            refs.confirmButton.addEventListener("click", () => {
                close();
                finish(true);
            });
            refs.confirmButton.focus();
        });
    };

    const showCustomModal = (spec) => {
        if (typeof shell.showDialog === "function") {
            return shell.showDialog(spec);
        }
        const dialog = createElement(documentObject, "div", {
            className: `skit-dialog skit-dialog-${spec.width ?? "md"}`,
        });
        const header = createElement(documentObject, "div", { className: "skit-dialog-header" });
        header.append(
            createElement(documentObject, "h3", {
                className: "skit-dialog-title",
                textContent: spec.title,
            }),
            createElement(documentObject, "span", {
                className: "skit-dialog-hint",
                textContent: "Escape closes",
            })
        );
        const bodyHost = createElement(documentObject, "div", { className: "skit-dialog-body" });
        dialog.append(header, bodyHost);

        let bodyCleanup = null;
        if (typeof spec.body === "function") {
            bodyCleanup = spec.body(bodyHost) ?? null;
        } else if (typeof spec.body === "string") {
            bodyHost.textContent = spec.body;
        }

        const closeModal = openLocalModal(dialog, () => {
            if (typeof bodyCleanup === "function") {
                bodyCleanup();
                bodyCleanup = null;
            }
        });
        return {
            close() {
                if (typeof bodyCleanup === "function") {
                    bodyCleanup();
                    bodyCleanup = null;
                }
                closeModal();
            },
        };
    };

    const showShortcutsModal = (title, sections) =>
        showCustomModal({
            body(container) {
                container.appendChild(buildShortcutsList(documentObject, sections));
            },
            title,
            width: "lg",
        });

    const showPopover = (spec) => {
        closeActivePopover();
        if (typeof shell.showPopover === "function") {
            let closeRef = null;
            const handle = shell.showPopover({
                ...spec,
                mount(container, shellClose) {
                    const userCleanup = spec.mount(container, shellClose);
                    return () => {
                        if (activePopoverClose === closeRef) {
                            activePopoverClose = null;
                        }
                        if (typeof userCleanup === "function") {
                            userCleanup();
                        }
                    };
                },
            });
            closeRef = () => handle.close();
            activePopoverClose = closeRef;
            return {
                close() {
                    closeActivePopover();
                },
            };
        }

        const popoverController = new AbortController();
        const popover = createElement(documentObject, "div", {
            attrs: { "aria-label": spec.ariaLabel, role: "menu" },
            className: "skit-popover",
        });
        let mountCleanup = null;
        let closed = false;

        const close = () => {
            if (closed) {
                return;
            }
            closed = true;
            if (activePopoverClose === close) {
                activePopoverClose = null;
            }
            popoverController.abort();
            if (typeof mountCleanup === "function") {
                mountCleanup();
                mountCleanup = null;
            }
            if (popover.parentNode) {
                popover.parentNode.removeChild(popover);
            }
        };

        mountCleanup = spec.mount(popover, close) ?? null;
        if (documentObject.body) {
            documentObject.body.appendChild(popover);
        }
        positionPopover(popover, spec.anchor, spec.placement ?? "top", globalObject);

        documentObject.addEventListener(
            "mousedown",
            (event) => {
                const target = /** @type {Node | null} */ (event.target);
                if (!popover.contains(target) && !spec.anchor.contains(target)) {
                    close();
                }
            },
            { capture: true, signal: popoverController.signal }
        );
        documentObject.addEventListener(
            "keydown",
            (event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                }
            },
            { capture: true, signal: popoverController.signal }
        );

        activePopoverClose = close;
        return { close };
    };

    return {
        closeAll() {
            closeActivePopover();
            closeAllModals();
        },
        confirm,
        dispose() {
            closeActivePopover();
            closeAllModals();
        },
        isModalOpen() {
            return activeModalClosers.size > 0;
        },
        isPopoverOpen() {
            return activePopoverClose !== null;
        },
        prompt,
        showCustomModal,
        showPopover,
        showShortcutsModal,
    };
}

/**
 * Builds the safe-DOM confirmation dialog structure.
 * @param {Document} documentObject DOM document factory.
 * @param {ShellDialogSpec} spec Confirmation dialog specification.
 * @returns {{ cancelButton: HTMLElement, confirmButton: HTMLElement, dialog: HTMLElement }}
 */
function buildConfirmDialog(documentObject, spec) {
    const dialog = createElement(documentObject, "div", { className: "skit-dialog skit-dialog-sm" });
    const title = createElement(documentObject, "h3", {
        className: "skit-dialog-title",
        textContent: spec.title,
    });
    const message = createElement(documentObject, "p", {
        className: "skit-dialog-message",
        textContent: typeof spec.body === "string" ? spec.body : "",
    });
    const actions = createElement(documentObject, "div", { className: "skit-dialog-actions" });
    const cancelButton = createElement(documentObject, "button", {
        attrs: { "data-skit-dialog-cancel": "true" },
        className: "skit-btn",
        textContent: spec.cancelLabel ?? "Cancel",
        type: "button",
    });
    const confirmButton = createElement(documentObject, "button", {
        attrs: { "data-skit-dialog-confirm": "true" },
        className: spec.confirmDanger ? "skit-btn skit-btn-danger" : "skit-btn skit-btn-primary",
        textContent: spec.confirmLabel ?? "Confirm",
        type: "button",
    });
    actions.append(cancelButton, confirmButton);
    dialog.append(title, message, actions);
    return { cancelButton, confirmButton, dialog };
}

/**
 * Builds the Folio-aligned prompt dialog (`New folder`, `Rename`) with inline validation error.
 * @param {Document} documentObject DOM document factory.
 * @param {ShellPromptSpec} spec Prompt specification.
 * @returns {{
 *   cancelButton: HTMLElement,
 *   confirmButton: HTMLElement,
 *   dialog: HTMLElement,
 *   errorNode: HTMLElement,
 *   input: HTMLInputElement,
 * }}
 */
function buildPromptDialog(documentObject, spec) {
    const dialog = createElement(documentObject, "div", { className: "skit-dialog skit-dialog-sm" });
    const title = createElement(documentObject, "h3", {
        className: "skit-dialog-title",
        textContent: spec.title,
    });
    const input = /** @type {HTMLInputElement} */ (
        createElement(documentObject, "input", {
            attrs: {
                "aria-label": spec.label ?? spec.title,
                "data-skit-prompt-input": "true",
            },
            className: "skit-prompt-input",
            placeholder: spec.placeholder ?? "",
            type: "text",
        })
    );
    input.value = spec.defaultValue ?? "";

    const errorNode = createElement(documentObject, "div", {
        className: "skit-dialog-error",
        hidden: true,
    });
    const actions = createElement(documentObject, "div", { className: "skit-dialog-actions" });
    const cancelButton = createElement(documentObject, "button", {
        attrs: { "data-skit-dialog-cancel": "true" },
        className: "skit-btn",
        textContent: "Cancel",
        type: "button",
    });
    const confirmButton = createElement(documentObject, "button", {
        attrs: { "data-skit-dialog-confirm": "true" },
        className: "skit-btn skit-btn-primary",
        textContent: spec.confirmLabel ?? "Confirm",
        type: "button",
    });
    actions.append(cancelButton, confirmButton);
    dialog.append(title, input, errorNode, actions);
    return { cancelButton, confirmButton, dialog, errorNode, input };
}

/**
 * Renders categorized keyboard shortcut rows with `<kbd>` badges matching the Folio modal.
 * @param {Document} documentObject DOM document factory.
 * @param {ReadonlyArray<{ items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>, title: string }>} sections Shortcut sections.
 * @returns {DocumentFragment}
 */
function buildShortcutsList(documentObject, sections) {
    const fragment = documentObject.createDocumentFragment();
    for (const section of sections) {
        const block = createElement(documentObject, "section", { className: "skit-shortcuts-section" });
        block.appendChild(
            createElement(documentObject, "h4", {
                className: "skit-shortcuts-heading",
                textContent: section.title,
            })
        );
        for (const item of section.items) {
            block.appendChild(buildShortcutRow(documentObject, item));
        }
        fragment.appendChild(block);
    }
    return fragment;
}

/**
 * Builds one description-plus-keycaps row for the keyboard shortcuts modal.
 * @param {Document} documentObject DOM document factory.
 * @param {{ description: string, keys: ReadonlyArray<string>, note?: string }} item Shortcut descriptor.
 * @returns {HTMLElement}
 */
function buildShortcutRow(documentObject, item) {
    const row = createElement(documentObject, "div", { className: "skit-shortcuts-row" });
    const desc = createElement(documentObject, "span", {
        className: "skit-shortcuts-desc",
        textContent: item.description,
    });
    const keyGroup = createElement(documentObject, "span", { className: "skit-shortcuts-keys" });
    for (const token of item.keys) {
        if (token === "/" || token === "+") {
            keyGroup.appendChild(
                createElement(documentObject, "span", {
                    className: "skit-shortcuts-sep",
                    textContent: token,
                })
            );
        } else {
            keyGroup.appendChild(createKbdBadge(documentObject, token));
        }
    }
    if (typeof item.note === "string" && item.note.length > 0) {
        keyGroup.appendChild(
            createElement(documentObject, "span", {
                className: "skit-shortcuts-note",
                textContent: item.note,
            })
        );
    }
    row.append(desc, keyGroup);
    return row;
}

/**
 * Positions an anchored popover above or below `anchor` clamped inside viewport bounds.
 * @param {HTMLElement} popover Floating popover element.
 * @param {HTMLElement} anchor Trigger element.
 * @param {"top" | "bottom"} placement Preferred vertical side.
 * @param {Record<string, any>} globalObject Window or global object.
 */
function positionPopover(popover, anchor, placement, globalObject) {
    const anchorRect = readBoundingRect(anchor) ?? {
        bottom: 40,
        height: 30,
        left: 16,
        right: 46,
        top: 10,
        width: 30,
    };
    const popRect = readBoundingRect(popover);
    const width = popRect && popRect.width > 0 ? popRect.width : POPOVER_ESTIMATED_WIDTH_PX;
    const height = popRect && popRect.height > 0 ? popRect.height : POPOVER_ESTIMATED_HEIGHT_PX;
    const viewportWidth = Number.isFinite(globalObject.innerWidth) ? globalObject.innerWidth : 1200;
    const viewportHeight = Number.isFinite(globalObject.innerHeight) ? globalObject.innerHeight : 800;

    const rawTop = placement === "bottom" ? anchorRect.bottom + 6 : anchorRect.top - height - 6;
    const left = clampNumber(anchorRect.left, POPOVER_MARGIN_PX, Math.max(POPOVER_MARGIN_PX, viewportWidth - width - POPOVER_MARGIN_PX));
    const top = clampNumber(rawTop, POPOVER_MARGIN_PX, Math.max(POPOVER_MARGIN_PX, viewportHeight - height - POPOVER_MARGIN_PX));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
}

/**
 * Selects either the filename stem (excluding extension) or the entire prompt input value.
 * @param {HTMLInputElement} input Prompt input element.
 * @param {boolean} selectStem Whether to stop selection before the last extension dot.
 */
function selectInputStemOrAll(input, selectStem) {
    const value = input.value;
    if (selectStem && typeof input.setSelectionRange === "function") {
        const dotIndex = value.lastIndexOf(".");
        if (dotIndex > 0) {
            input.setSelectionRange(0, dotIndex);
            return;
        }
    }
    if (typeof input.select === "function") {
        input.select();
    }
}

/**
 * @typedef {{
 *   closeAll: () => void,
 *   confirm: (spec: ShellDialogSpec) => Promise<boolean>,
 *   dispose: () => void,
 *   isModalOpen: () => boolean,
 *   isPopoverOpen: () => boolean,
 *   prompt: (spec: ShellPromptSpec) => Promise<string | null>,
 *   showCustomModal: (spec: ShellDialogSpec) => { close: () => void },
 *   showPopover: (spec: ShellPopoverSpec) => { close: () => void },
 *   showShortcutsModal: (
 *     title: string,
 *     sections: ReadonlyArray<{
 *       items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>,
 *       title: string,
 *     }>
 *   ) => { close: () => void },
 * }} OverlayService
 */
