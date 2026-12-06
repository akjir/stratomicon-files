// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Unified Dialog, Prompt, Confirm, Anchored Popover, and Keyboard Shortcuts overlay service.
 * Delegates to Stratomicon Shell API primitives when available and provides a safe-DOM fallback
 * tracked by `isModalOpen()` and cleaned up deterministically on `dispose()`.
 */

import { clampNumber, createElement, createKbdBadge, readBoundingRect } from "./dom_helpers.js";

const POPOVER_ESTIMATED_HEIGHT_PX = 210;
const POPOVER_ESTIMATED_WIDTH_PX = 220;
const POPOVER_MARGIN_PX = 8;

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
    let disposed = false;
    let pendingDelegatedModalCount = 0;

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

    const trackDelegatedModal = (invokeModal) => {
        pendingDelegatedModalCount += 1;
        let promise;
        try {
            promise = Promise.resolve(invokeModal());
        } catch (error) {
            pendingDelegatedModalCount = Math.max(0, pendingDelegatedModalCount - 1);
            return Promise.reject(error);
        }
        return promise.finally(() => {
            pendingDelegatedModalCount = Math.max(0, pendingDelegatedModalCount - 1);
        });
    };

    const openLocalModal = (dialogElement, onDismiss) => {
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
            onDismiss?.();
        };

        backdrop.addEventListener(
            "mousedown",
            (event) => {
                if (event.target === backdrop) {
                    close();
                }
            },
            { signal: modalController.signal }
        );
        documentObject.addEventListener(
            "keydown",
            (event) => {
                if (event.key !== "Escape" || !isTopMostModal(activeModalClosers, close)) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation?.();
                close();
            },
            { capture: true, signal: modalController.signal }
        );

        activeModalClosers.add(close);
        return close;
    };

    const choose = (spec) => {
        if (disposed) {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            let settled = false;
            const finish = (outcome) => {
                if (settled) {
                    return;
                }
                settled = true;
                resolve(outcome);
            };

            /** @type {HTMLButtonElement | null} */
            let defaultFocusButton = null;
            let bodyMounted = false;
            let closeDialog = () => {};

            const mountChoiceContent = (container) => {
                bodyMounted = true;
                const refs = buildChoiceContent(documentObject, spec, (action, applyToAll) => {
                    finish({ action, applyToAll });
                    closeDialog();
                });
                defaultFocusButton = refs.defaultButton;
                container.replaceChildren(refs.root);
                return () => {
                    refs.cleanup();
                    finish(null);
                };
            };

            const handle = showCustomModal({
                body: mountChoiceContent,
                title: spec.title,
                width: spec.width ?? "md",
            });
            closeDialog = () => handle.close();
            if (!bodyMounted) {
                finish(null);
                return;
            }
            if (defaultFocusButton && typeof defaultFocusButton.focus === "function") {
                defaultFocusButton.focus();
            }
        });
    };

    const prompt = (spec) => {
        if (disposed) {
            return Promise.resolve(null);
        }
        closeActivePopover();
        if (typeof shell.showPrompt === "function") {
            return trackDelegatedModal(() => shell.showPrompt(spec));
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
                finish(candidate);
                close();
            };

            refs.cancelButton.addEventListener("click", () => {
                finish(null);
                close();
            });
            refs.confirmButton.addEventListener("click", submit);
            refs.input.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    event.stopPropagation();
                    submit();
                }
            });

            refs.input.focus();
            selectInputStemOrAll(refs.input, Boolean(spec.selectStem));
        });
    };

    const confirm = (spec) => {
        if (disposed) {
            return Promise.resolve(false);
        }
        closeActivePopover();
        if (typeof shell.showConfirm === "function") {
            return trackDelegatedModal(() => shell.showConfirm(spec));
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
                finish(false);
                close();
            });
            refs.confirmButton.addEventListener("click", () => {
                finish(true);
                close();
            });
            refs.confirmButton.focus();
        });
    };

    const showCustomModal = (spec) => {
        if (disposed) {
            return { close() {} };
        }
        closeActivePopover();
        if (typeof shell.showDialog === "function") {
            return openDelegatedModal(shell, spec, activeModalClosers);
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

        const runBodyCleanup = () => {
            if (typeof bodyCleanup === "function") {
                const cleanup = bodyCleanup;
                bodyCleanup = null;
                cleanup();
            }
        };

        const closeModal = openLocalModal(dialog, runBodyCleanup);
        return {
            close() {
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
        if (disposed) {
            return { close() {} };
        }
        closeActivePopover();
        if (typeof shell.showPopover === "function") {
            return openDelegatedPopover(
                shell,
                spec,
                () => activePopoverClose,
                (nextCloser) => {
                    activePopoverClose = nextCloser;
                }
            );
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
                const cleanup = mountCleanup;
                mountCleanup = null;
                cleanup();
            }
            if (popover.parentNode) {
                popover.parentNode.removeChild(popover);
            }
        };

        mountCleanup = spec.mount(popover, close) ?? null;
        if (closed) {
            if (typeof mountCleanup === "function") {
                const cleanup = mountCleanup;
                mountCleanup = null;
                cleanup();
            }
            return { close };
        }
        if (documentObject.body) {
            documentObject.body.appendChild(popover);
        }
        positionPopover(popover, spec.anchor, spec.placement ?? "top", spec.align ?? "start", globalObject);

        documentObject.addEventListener(
            "mousedown",
            (event) => {
                const target = /** @type {Node | null} */ (event.target);
                const insideAnchor =
                    typeof spec.anchor?.contains === "function" && spec.anchor.contains(target);
                if (!popover.contains(target) && !insideAnchor) {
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
        choose,
        closeAll() {
            closeActivePopover();
            closeAllModals();
        },
        closePopover: closeActivePopover,
        confirm,
        dispose() {
            disposed = true;
            closeActivePopover();
            closeAllModals();
        },
        isModalOpen() {
            return !disposed && (activeModalClosers.size > 0 || pendingDelegatedModalCount > 0);
        },
        isPopoverOpen() {
            return !disposed && activePopoverClose !== null;
        },
        prompt,
        showCustomModal,
        showPopover,
        showShortcutsModal,
    };
}

/**
 * Builds the safe-DOM multi-action choice content (for example Replace / Skip / Keep both)
 * with optional batch apply-to-all checkbox and left/right keyboard focus cycling.
 * @param {Document} documentObject DOM document factory.
 * @param {OverlayChoiceSpec} spec Choice dialog specification.
 * @param {(actionId: string, applyToAll: boolean) => void} onSelect Selection callback.
 * @returns {{ cleanup: () => void, defaultButton: HTMLButtonElement | null, root: HTMLElement }}
 */
function buildChoiceContent(documentObject, spec, onSelect) {
    const contentAbort = new AbortController();
    const root = createElement(documentObject, "div", { className: "skit-choice-dialog" });
    if (typeof spec.lead === "string" && spec.lead.length > 0) {
        root.appendChild(
            createElement(documentObject, "p", {
                className: "skit-choice-lead",
                textContent: spec.lead,
            })
        );
    }
    if (typeof spec.message === "string" && spec.message.length > 0) {
        root.appendChild(
            createElement(documentObject, "p", {
                className: "skit-dialog-message",
                textContent: spec.message,
            })
        );
    }

    /** @type {HTMLInputElement | null} */
    let applyCheckbox = null;
    if (typeof spec.applyToAllLabel === "string" && spec.applyToAllLabel.length > 0) {
        const label = createElement(documentObject, "label", { className: "skit-choice-apply-all" });
        applyCheckbox = /** @type {HTMLInputElement} */ (
            createElement(documentObject, "input", {
                attrs: { "data-skit-choice-apply-all": "true" },
                type: "checkbox",
            })
        );
        label.append(applyCheckbox, createElement(documentObject, "span", { textContent: spec.applyToAllLabel }));
        root.appendChild(label);
    }

    const actions = createElement(documentObject, "div", { className: "skit-dialog-actions" });
    /** @type {Array<HTMLButtonElement>} */
    const enabledButtons = [];
    /** @type {HTMLButtonElement | null} */
    let defaultButton = null;

    for (const option of spec.choices) {
        const variantClass =
            option.variant === "primary"
                ? "skit-btn skit-btn-primary"
                : option.variant === "danger"
                  ? "skit-btn skit-btn-danger"
                  : "skit-btn";
        const button = /** @type {HTMLButtonElement} */ (
            createElement(documentObject, "button", {
                attrs: { "data-skit-choice": option.id },
                className: variantClass,
                disabled: Boolean(option.disabled),
                textContent: option.label,
                type: "button",
            })
        );
        button.addEventListener(
            "click",
            () => {
                onSelect(option.id, Boolean(applyCheckbox?.checked));
            },
            { signal: contentAbort.signal }
        );
        actions.appendChild(button);
        if (!option.disabled) {
            enabledButtons.push(button);
            if (option.defaultFocus) {
                defaultButton = button;
            }
        }
    }
    if (defaultButton === null && enabledButtons.length > 0) {
        defaultButton = enabledButtons[enabledButtons.length - 1];
    }

    actions.addEventListener(
        "keydown",
        (event) => {
            if (enabledButtons.length < 2 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) {
                return;
            }
            const currentIndex = enabledButtons.indexOf(
                /** @type {HTMLButtonElement} */ (documentObject.activeElement)
            );
            if (currentIndex < 0) {
                return;
            }
            event.preventDefault();
            const delta = event.key === "ArrowRight" ? 1 : -1;
            const nextIndex = (currentIndex + delta + enabledButtons.length) % enabledButtons.length;
            enabledButtons[nextIndex].focus();
        },
        { signal: contentAbort.signal }
    );

    root.appendChild(actions);
    return {
        cleanup: () => contentAbort.abort(),
        defaultButton,
        root,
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
 * Builds one titled section of keyboard shortcut rows.
 * @param {Document} documentObject DOM document factory.
 * @param {{ items: ReadonlyArray<{ description: string, keys: ReadonlyArray<string>, note?: string }>, title: string }} section Shortcut section.
 * @returns {HTMLElement}
 */
function buildShortcutSection(documentObject, section) {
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
    return block;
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
        fragment.appendChild(buildShortcutSection(documentObject, section));
    }
    return fragment;
}

/**
 * Returns true when `closer` is the top-most (most recently opened) modal in `activeModalClosers`.
 * @param {Set<() => void>} activeModalClosers Active modal closer set in open order.
 * @param {() => void} closer Candidate modal closer.
 * @returns {boolean}
 */
function isTopMostModal(activeModalClosers, closer) {
    let topMostCloser = null;
    for (const candidate of activeModalClosers) {
        topMostCloser = candidate;
    }
    return topMostCloser === closer;
}

/**
 * Opens a Shell-delegated custom dialog with deterministic mount and synchronous-dismiss tracking.
 * @param {Partial<ShellPluginApi>} shell Host shell API.
 * @param {ShellDialogSpec} spec Dialog specification.
 * @param {Set<() => void>} activeModalClosers Active modal closer registry.
 * @returns {{ close: () => void }}
 */
function openDelegatedModal(shell, spec, activeModalClosers) {
    let closeRef = null;
    let closed = false;
    let dismissed = false;
    let mounted = false;

    const mountBody = (container) => {
        mounted = true;
        let userCleanup = null;
        if (typeof spec.body === "function") {
            userCleanup = spec.body(container) ?? null;
        } else if (spec.body !== undefined && spec.body !== null) {
            container.textContent = String(spec.body);
        }
        return () => {
            closed = true;
            dismissed = true;
            if (closeRef !== null) {
                activeModalClosers.delete(closeRef);
            }
            if (typeof userCleanup === "function") {
                const cleanup = userCleanup;
                userCleanup = null;
                cleanup();
            }
        };
    };

    const handle = shell.showDialog({ ...spec, body: mountBody });
    if (!mounted || dismissed) {
        return { close() {} };
    }
    closeRef = () => {
        if (closed) {
            return;
        }
        closed = true;
        activeModalClosers.delete(closeRef);
        handle?.close?.();
    };
    activeModalClosers.add(closeRef);
    return { close: closeRef };
}

/**
 * Opens a Shell-delegated popover with stale-handle isolation and synchronous-dismiss tracking.
 * @param {Partial<ShellPluginApi>} shell Host shell API.
 * @param {ShellPopoverSpec} spec Popover specification.
 * @param {() => (() => void) | null} getActivePopoverClose Reader for current active popover closer.
 * @param {(nextCloser: (() => void) | null) => void} setActivePopoverClose Writer for active popover closer.
 * @returns {{ close: () => void }}
 */
function openDelegatedPopover(shell, spec, getActivePopoverClose, setActivePopoverClose) {
    let closeRef = null;
    let closed = false;
    let dismissed = false;
    let mounted = false;

    const mountPopover = (container, shellClose) => {
        mounted = true;
        let userCleanup = null;
        const wrappedShellClose = () => {
            closed = true;
            dismissed = true;
            if (getActivePopoverClose() === closeRef) {
                setActivePopoverClose(null);
            }
            shellClose?.();
        };
        userCleanup = spec.mount(container, wrappedShellClose) ?? null;
        if (dismissed && typeof userCleanup === "function") {
            const cleanup = userCleanup;
            userCleanup = null;
            cleanup();
        }
        return () => {
            closed = true;
            dismissed = true;
            if (getActivePopoverClose() === closeRef) {
                setActivePopoverClose(null);
            }
            if (typeof userCleanup === "function") {
                const cleanup = userCleanup;
                userCleanup = null;
                cleanup();
            }
        };
    };

    const handle = shell.showPopover({ ...spec, mount: mountPopover });
    if (!mounted || dismissed) {
        return { close() {} };
    }
    closeRef = () => {
        if (closed) {
            return;
        }
        closed = true;
        if (getActivePopoverClose() === closeRef) {
            setActivePopoverClose(null);
        }
        handle?.close?.();
    };
    setActivePopoverClose(closeRef);
    return { close: closeRef };
}

/**
 * Positions an anchored popover above or below `anchor` clamped inside viewport bounds.
 * @param {HTMLElement} popover Floating popover element.
 * @param {HTMLElement} anchor Trigger element.
 * @param {"top" | "bottom"} placement Preferred vertical side.
 * @param {"start" | "end"} align Horizontal alignment relative to `anchor`.
 * @param {Record<string, any>} globalObject Window or global object.
 */
function positionPopover(popover, anchor, placement, align, globalObject) {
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

    const rawLeft = align === "end" ? anchorRect.right - width : anchorRect.left;
    const rawTop = placement === "bottom" ? anchorRect.bottom + 6 : anchorRect.top - height - 6;
    const left = clampNumber(rawLeft, POPOVER_MARGIN_PX, Math.max(POPOVER_MARGIN_PX, viewportWidth - width - POPOVER_MARGIN_PX));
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
 *   defaultFocus?: boolean,
 *   disabled?: boolean,
 *   id: string,
 *   label: string,
 *   variant?: "danger" | "default" | "primary",
 * }} OverlayChoiceOption
 */

/**
 * @typedef {{
 *   applyToAllLabel?: string | null,
 *   choices: ReadonlyArray<OverlayChoiceOption>,
 *   lead?: string,
 *   message?: string,
 *   title: string,
 *   width?: "sm" | "md" | "lg",
 * }} OverlayChoiceSpec
 */

/**
 * @typedef {{
 *   choose: (spec: OverlayChoiceSpec) => Promise<{ action: string, applyToAll: boolean } | null>,
 *   closeAll: () => void,
 *   closePopover: () => void,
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
