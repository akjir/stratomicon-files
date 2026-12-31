// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Safe-DOM batch multi-file rename modal (`Pattern`, `Prefix / suffix`, and literal `Find & replace`)
 * with live conflict preview, bounded async sibling probing, and deterministic `AbortController` cleanup.
 */

import { getParentPath, normalizePathCompareKey } from "../domain/file_browser_paths.js";
import { getExplorerStyleScope } from "../domain/file_browser_ui_helpers.js";
import { computeBatchRenamePlan } from "../ops/file_browser_batch_rename.js";
import {
    BATCH_RENAME_MODES,
    CASE_TRANSFORMS,
    createDefaultBatchRenameSpec,
    NUMBER_PLACEMENTS,
} from "../ops/file_browser_batch_rename_plan.js";

const MAX_PREVIEW_ROWS = 100;
const MAX_SIBLING_PROBE_CONCURRENCY = 8;
const TOKEN_CHIPS = Object.freeze([
    Object.freeze({ hint: "Original name", token: "{name}" }),
    Object.freeze({ hint: "Sequence number", token: "{n}" }),
    Object.freeze({ hint: "Extension", token: "{ext}" }),
    Object.freeze({ hint: "Parent folder", token: "{parent}" }),
]);

/**
 * Opens the interactive batch rename modal and resolves with a validated `BatchRenamePlan` on submit,
 * or `null` when canceled, closed via Escape/backdrop, or aborted by lifecycle teardown.
 * @param {BatchRenameModalOptions} options Modal dependencies and selected entries.
 * @returns {Promise<import("../ops/file_browser_batch_rename.js").BatchRenamePlan | null>}
 */
export function openBatchRenameModal(options) {
    const { entries, lifecycleSignal, overlays } = options;
    if (
        lifecycleSignal?.aborted ||
        typeof overlays?.showCustomModal !== "function" ||
        !Array.isArray(entries) ||
        entries.length === 0
    ) {
        return Promise.resolve(null);
    }

    return new Promise((resolve) => {
        let settled = false;
        const finish = (plan) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(plan);
        };

        let bodyMounted = false;
        /** @type {{ close: () => void } | null} */
        let modalHandle = null;
        let pendingClose = false;
        const closeModal = () => {
            if (modalHandle !== null) {
                modalHandle.close();
            } else {
                pendingClose = true;
            }
        };

        modalHandle = overlays.showCustomModal({
            body: (container) => {
                bodyMounted = true;
                return mountBatchRenameModalBody(options, container, finish, closeModal);
            },
            title: `Rename ${entries.length} items`,
            width: "lg",
        });

        if (pendingClose) {
            pendingClose = false;
            modalHandle?.close();
            return;
        }
        if (!bodyMounted) {
            finish(null);
        }
    });
}

function buildBatchRenameControls(deps) {
    const { components, documentObject, draft, entryCount, hasFiles, onCancel, onChange, onModeChange, onSubmit, signal } = deps;
    const bindInput = (ariaLabel, attrName, draftKey, extra = {}) =>
        components.createInput(documentObject, {
            ariaLabel,
            attrs: { [attrName]: "true", ...(extra.attrs ?? {}) },
            mono: true,
            onInput: (value) => {
                draft[draftKey] = value;
                onChange();
            },
            placeholder: extra.placeholder,
            signal,
            type: extra.type,
            value: String(draft[draftKey] ?? ""),
        });

    const patternInput = bindInput("Pattern", "data-sf-batch-pattern", "pattern", { placeholder: "{name}-{n}" });
    const prefixInput = bindInput("Prefix", "data-sf-batch-prefix", "prefix", { placeholder: "e.g. 2026-" });
    const suffixInput = bindInput("Suffix", "data-sf-batch-suffix", "suffix", { placeholder: "e.g. -final" });
    const numberSeparatorInput = bindInput("Separator", "data-sf-batch-number-sep", "numberSeparator", { placeholder: "-" });
    const startInput = bindInput("Start at", "data-sf-batch-start", "start", { attrs: { min: "0", step: "1" }, type: "number" });
    const stepInput = bindInput("Step", "data-sf-batch-step", "step", { attrs: { min: "1", step: "1" }, type: "number" });
    const digitsInput = bindInput("Digits", "data-sf-batch-digits", "digits", { attrs: { max: "8", min: "1", step: "1" }, type: "number" });
    const findInput = bindInput("Find text", "data-sf-batch-find", "findText", { placeholder: "Literal text to replace" });
    const replaceInput = bindInput("Replace with", "data-sf-batch-replace", "replaceText", { placeholder: "Replacement text" });

    const numberPlacementSelect = components.createSelect(documentObject, {
        ariaLabel: "Numbering",
        attrs: { "data-sf-batch-number-placement": "true" },
        onChange: (value) => {
            draft.numberPlacement = value;
            onModeChange();
        },
        options: [
            { label: "None", value: NUMBER_PLACEMENTS.NONE },
            { label: "Before name", value: NUMBER_PLACEMENTS.PREFIX },
            { label: "After name", value: NUMBER_PLACEMENTS.SUFFIX },
        ],
        signal,
        value: draft.numberPlacement,
    });
    const caseSelect = components.createSelect(documentObject, {
        ariaLabel: "Letter case",
        attrs: { "data-sf-batch-case": "true" },
        onChange: (value) => {
            draft.caseTransform = value;
            onChange();
        },
        options: [
            { label: "Keep original", value: CASE_TRANSFORMS.KEEP },
            { label: "lowercase", value: CASE_TRANSFORMS.LOWER },
            { label: "UPPERCASE", value: CASE_TRANSFORMS.UPPER },
        ],
        signal,
        value: draft.caseTransform,
    });
    const matchCaseToggle = components.createToggle(documentObject, {
        attrs: { "data-sf-batch-match-case": "true" },
        checked: draft.matchCase,
        label: "Case sensitive",
        onChange: (checked) => {
            draft.matchCase = checked;
            onChange();
        },
        signal,
    });
    const replaceAllToggle = components.createToggle(documentObject, {
        attrs: { "data-sf-batch-replace-all": "true" },
        checked: draft.replaceAll,
        label: "Replace all",
        onChange: (checked) => {
            draft.replaceAll = checked;
            onChange();
        },
        signal,
    });
    const keepExtensionToggle = components.createToggle(documentObject, {
        attrs: { "data-sf-batch-keep-ext": "true" },
        checked: draft.keepExtension,
        disabled: !hasFiles,
        label: "Keep file extensions",
        onChange: (checked) => {
            draft.keepExtension = checked;
            onChange();
        },
        signal,
    });

    const handleInputKeyDown = (event) => {
        if (event?.key === "Enter" && !event?.isComposing) {
            event.preventDefault?.();
            event.stopPropagation?.();
            onSubmit();
        }
    };
    for (const input of [
        patternInput, prefixInput, suffixInput, numberSeparatorInput,
        startInput, stepInput, digitsInput, findInput, replaceInput,
    ]) {
        input.addEventListener("keydown", handleInputKeyDown, { signal });
    }

    const cancelButton = components.createButton(documentObject, {
        attrs: { "data-sf-batch-cancel": "true" },
        label: "Cancel",
        onClick: onCancel,
        signal,
    });
    const submitButton = components.createButton(documentObject, {
        attrs: { "data-sf-batch-submit": "true" },
        label: `Rename ${entryCount} items`,
        onClick: onSubmit,
        signal,
        variant: "solid",
    });
    const modeTabs = components.createTabs(documentObject, {
        activeId: draft.mode,
        ariaLabel: "Batch rename mode",
        onChange: (nextMode) => {
            draft.mode = nextMode;
            onModeChange(true);
        },
        signal,
        tabs: [
            { id: BATCH_RENAME_MODES.PATTERN, label: "Pattern" },
            { id: BATCH_RENAME_MODES.AFFIX, label: "Prefix / suffix" },
            { id: BATCH_RENAME_MODES.REPLACE, label: "Find & replace" },
        ],
        variant: "segmented",
    });

    return {
        cancelButton, caseSelect, digitsInput, findInput, keepExtensionToggle,
        matchCaseToggle, modeTabs, numberPlacementSelect, numberSeparatorInput,
        patternInput, prefixInput, replaceAllToggle, replaceInput, startInput,
        stepInput, submitButton, suffixInput,
    };
}

function buildBatchRenameLayout(documentObject, components, dom, scope, controls, draft, onChange, signal) {
    const tokenChipBar = dom.createElement(documentObject, "div", {
        children: TOKEN_CHIPS.map((chip) =>
            components.createButton(documentObject, {
                attrs: { "data-sf-batch-token": chip.token },
                className: scope.className("batch-rename-chip"),
                label: chip.token,
                onClick: () =>
                    insertTokenIntoPatternInput(controls.patternInput, chip.token, (nextValue) => {
                        draft.pattern = nextValue;
                        onChange();
                    }),
                signal,
                size: "xs",
                title: chip.hint,
                variant: "ghost",
            })
        ),
        className: scope.className("batch-rename-chips"),
    });

    const patternSection = dom.createElement(documentObject, "div", {
        children: [
            createLabeledControl(documentObject, dom, scope, "Pattern", controls.patternInput),
            tokenChipBar,
        ],
        className: scope.className("batch-rename-section"),
    });
    const affixSection = dom.createElement(documentObject, "div", {
        children: [
            dom.createElement(documentObject, "div", {
                children: [
                    createLabeledControl(documentObject, dom, scope, "Prefix", controls.prefixInput),
                    createLabeledControl(documentObject, dom, scope, "Suffix", controls.suffixInput),
                ],
                className: scope.className("batch-rename-grid-2"),
            }),
            dom.createElement(documentObject, "div", {
                children: [
                    createLabeledControl(documentObject, dom, scope, "Numbering", controls.numberPlacementSelect),
                    createLabeledControl(documentObject, dom, scope, "Separator", controls.numberSeparatorInput),
                ],
                className: scope.className("batch-rename-grid-2"),
            }),
        ],
        className: scope.className("batch-rename-section"),
    });
    const replaceSection = dom.createElement(documentObject, "div", {
        children: [
            dom.createElement(documentObject, "div", {
                children: [
                    createLabeledControl(documentObject, dom, scope, "Find", controls.findInput),
                    createLabeledControl(documentObject, dom, scope, "Replace with", controls.replaceInput),
                ],
                className: scope.className("batch-rename-grid-2"),
            }),
            dom.createElement(documentObject, "div", {
                children: [controls.matchCaseToggle.root, controls.replaceAllToggle.root],
                className: scope.className("batch-rename-toggles"),
            }),
        ],
        className: scope.className("batch-rename-section"),
    });
    const numberingRow = dom.createElement(documentObject, "div", {
        children: [
            createLabeledControl(documentObject, dom, scope, "Start at", controls.startInput),
            createLabeledControl(documentObject, dom, scope, "Step", controls.stepInput),
            createLabeledControl(documentObject, dom, scope, "Digits", controls.digitsInput),
        ],
        className: scope.className("batch-rename-grid-3"),
    });
    const sharedOptionsRow = dom.createElement(documentObject, "div", {
        children: [
            createLabeledControl(documentObject, dom, scope, "Letter case", controls.caseSelect),
            dom.createElement(documentObject, "div", {
                children: [controls.keepExtensionToggle.root],
                className: scope.className("batch-rename-toggle-align"),
            }),
        ],
        className: scope.className("batch-rename-grid-2"),
    });

    const summaryBar = dom.createElement(documentObject, "div", {
        attrs: { "data-sf-batch-summary": "true" },
        className: scope.className("batch-rename-summary"),
    });
    const bannerHost = dom.createElement(documentObject, "div", {
        attrs: { "data-sf-batch-banner": "true" },
        className: scope.className("batch-rename-banner-host"),
    });
    const previewList = dom.createElement(documentObject, "div", {
        attrs: { "data-sf-batch-preview-list": "true", role: "list" },
        className: scope.className("batch-rename-preview-list"),
    });
    const previewMore = dom.createElement(documentObject, "div", {
        attrs: { "data-sf-batch-preview-more": "true" },
        className: scope.className("batch-rename-preview-more"),
    });
    const actionsRow = dom.createElement(documentObject, "div", {
        children: [controls.cancelButton, controls.submitButton],
        className: "skit-dialog-actions",
    });

    const formRoot = dom.createElement(documentObject, "div", {
        attrs: { "data-sf-batch-rename-form": "true" },
        children: [
            controls.modeTabs.root, patternSection, affixSection, replaceSection,
            numberingRow, sharedOptionsRow, summaryBar, bannerHost, previewList,
            previewMore, actionsRow,
        ],
        className: scope.className("batch-rename-dialog"),
    });

    return {
        affixSection, bannerHost, formRoot, numberingRow,
        patternSection, previewList, previewMore, replaceSection, summaryBar,
    };
}

function collectUniqueParentDirs(entries, pathMode) {
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {Array<string>} */
    const parents = [];
    for (const entry of entries) {
        const parentDir = getParentPath(entry.path, pathMode) ?? "";
        const parentKey = normalizePathCompareKey(parentDir, pathMode);
        if (!seen.has(parentKey)) {
            seen.add(parentKey);
            parents.push(parentDir);
        }
    }
    return parents;
}

function createLabeledControl(documentObject, dom, scope, labelText, control) {
    return dom.createElement(documentObject, "label", {
        children: [
            dom.createElement(documentObject, "span", {
                className: scope.className("batch-rename-label"),
                textContent: labelText,
            }),
            control,
        ],
        className: scope.className("batch-rename-field"),
    });
}

function focusPrimaryInput(mode, patternInput, prefixInput, findInput) {
    const target =
        mode === BATCH_RENAME_MODES.AFFIX
            ? prefixInput
            : mode === BATCH_RENAME_MODES.REPLACE
              ? findInput
              : patternInput;
    if (typeof target?.focus === "function") {
        target.focus();
    }
    if (mode === BATCH_RENAME_MODES.PATTERN && typeof target?.select === "function") {
        target.select();
    }
}

function formatPlanSummaryText(plan, probingSiblings) {
    if (probingSiblings) {
        return "Checking existing files...";
    }
    const parts = [`${plan.changedCount} to rename`, `${plan.unchangedCount} unchanged`];
    if (plan.errorCount > 0) {
        parts.push(`${plan.errorCount} ${plan.errorCount === 1 ? "conflict" : "conflicts"}`);
    }
    return parts.join(" · ");
}

function insertTokenIntoPatternInput(patternInput, token, onChange) {
    const value = String(patternInput.value ?? "");
    const start =
        typeof patternInput.selectionStart === "number" && Number.isFinite(patternInput.selectionStart)
            ? Math.max(0, Math.min(value.length, patternInput.selectionStart))
            : value.length;
    const end =
        typeof patternInput.selectionEnd === "number" && Number.isFinite(patternInput.selectionEnd)
            ? Math.max(start, Math.min(value.length, patternInput.selectionEnd))
            : start;
    const nextValue = `${value.slice(0, start)}${token}${value.slice(end)}`;
    patternInput.value = nextValue;
    const nextCursor = start + token.length;
    if (typeof patternInput.setSelectionRange === "function") {
        patternInput.setSelectionRange(nextCursor, nextCursor);
    }
    if (typeof patternInput.focus === "function") {
        patternInput.focus();
    }
    onChange(nextValue);
}

/**
 * Mounts the safe-DOM batch rename controls, live preview table, sibling probe, and submit actions.
 * @param {BatchRenameModalOptions} options Modal dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {(plan: import("../ops/file_browser_batch_rename.js").BatchRenamePlan | null) => void} finish Promise resolver.
 * @param {() => void} closeModal Dialog close callback.
 * @returns {() => void}
 */
function mountBatchRenameModalBody(options, container, finish, closeModal) {
    const { adapter, documentObject, entries, lifecycleSignal, state } = options;
    const { components, dom } = state.ui;
    const scope = getExplorerStyleScope(state.ui);
    const modalAbort = new AbortController();
    const signal = modalAbort.signal;
    const pathMode = state.capabilities.mode;
    const separator = state.capabilities.pathSeparator === "\\" ? "\\" : "/";
    const caseInsensitive = pathMode === "vault" || separator === "\\";
    const hasFiles = entries.some((entry) => !entry.isDir);

    /** @type {Record<string, any>} */
    const draft = { ...createDefaultBatchRenameSpec() };
    const existingSiblingsByParent = seedExistingSiblingsFromPane(state.pane.entries, pathMode, caseInsensitive);
    let probingSiblings = typeof adapter?.listDirectory === "function";
    let siblingsIncomplete = false;
    /** @type {import("../ops/file_browser_batch_rename.js").BatchRenamePlan} */
    let activePlan = computeBatchRenamePlan(entries, draft, {
        alreadyNormalizedSiblings: true,
        caseInsensitive,
        existingSiblingsByParent,
        mode: pathMode,
        separator,
    });

    const handleSubmit = () => {
        if (probingSiblings || !activePlan.canExecute) {
            return;
        }
        const confirmed = activePlan;
        finish(confirmed);
        closeModal();
    };
    const handleCancel = () => {
        finish(null);
        closeModal();
    };

    const syncControlVisibility = () => {
        layout.patternSection.hidden = draft.mode !== BATCH_RENAME_MODES.PATTERN;
        layout.affixSection.hidden = draft.mode !== BATCH_RENAME_MODES.AFFIX;
        layout.replaceSection.hidden = draft.mode !== BATCH_RENAME_MODES.REPLACE;
        const showNumbering =
            draft.mode === BATCH_RENAME_MODES.PATTERN ||
            (draft.mode === BATCH_RENAME_MODES.AFFIX && draft.numberPlacement !== NUMBER_PLACEMENTS.NONE);
        layout.numberingRow.hidden = !showNumbering;
        controls.numberSeparatorInput.disabled = draft.numberPlacement === NUMBER_PLACEMENTS.NONE;
    };

    const recomputeAndRender = () => {
        if (signal.aborted) {
            return;
        }
        activePlan = computeBatchRenamePlan(entries, draft, {
            alreadyNormalizedSiblings: true,
            caseInsensitive,
            existingSiblingsByParent,
            mode: pathMode,
            separator,
        });
        layout.summaryBar.textContent = formatPlanSummaryText(activePlan, probingSiblings);
        renderPlanBanner(documentObject, components, layout.bannerHost, activePlan, probingSiblings, siblingsIncomplete);
        renderPreviewRows(documentObject, dom, scope, layout.previewList, layout.previewMore, activePlan.items);
        controls.submitButton.disabled = probingSiblings || !activePlan.canExecute;
        controls.submitButton.textContent =
            activePlan.changedCount > 0
                ? `Rename ${activePlan.changedCount} item${activePlan.changedCount === 1 ? "" : "s"}`
                : "Rename";
    };

    const controls = buildBatchRenameControls({
        components,
        documentObject,
        draft,
        entryCount: entries.length,
        hasFiles,
        onCancel: handleCancel,
        onChange: recomputeAndRender,
        onModeChange: (focusInput = false) => {
            syncControlVisibility();
            recomputeAndRender();
            if (focusInput) {
                focusPrimaryInput(draft.mode, controls.patternInput, controls.prefixInput, controls.findInput);
            }
        },
        onSubmit: handleSubmit,
        signal,
    });
    const layout = buildBatchRenameLayout(
        documentObject,
        components,
        dom,
        scope,
        controls,
        draft,
        recomputeAndRender,
        signal
    );

    container.replaceChildren(layout.formRoot);
    syncControlVisibility();
    recomputeAndRender();
    focusPrimaryInput(draft.mode, controls.patternInput, controls.prefixInput, controls.findInput);

    if (probingSiblings) {
        void probeExistingSiblings(
            adapter,
            collectUniqueParentDirs(entries, pathMode),
            existingSiblingsByParent,
            pathMode,
            caseInsensitive,
            signal,
            lifecycleSignal
        )
            .then((result) => {
                siblingsIncomplete = result.incomplete;
            })
            .finally(() => {
                if (!signal.aborted && !lifecycleSignal?.aborted) {
                    probingSiblings = false;
                    recomputeAndRender();
                }
            });
    }

    const onLifecycleAbort = () => {
        finish(null);
        closeModal();
    };
    if (lifecycleSignal?.aborted) {
        onLifecycleAbort();
    } else if (typeof lifecycleSignal?.addEventListener === "function") {
        lifecycleSignal.addEventListener("abort", onLifecycleAbort, { once: true, signal });
    }

    return () => {
        modalAbort.abort();
        controls.modeTabs.dispose();
        finish(null);
    };
}

/**
 * Probes direct sibling entry names for each unique parent directory in bounded chunks (`max 8`)
 * so hidden files and multi-directory selections catch collisions before execution.
 * @param {Partial<import("../adapters/fs_adapter.js").ExplorerFsAdapter> | null | undefined} adapter Active adapter.
 * @param {ReadonlyArray<string>} parentDirs Unique parent directories to inspect.
 * @param {Map<string, Set<string>>} targetMap Mutable pre-normalized sibling map updated in place.
 * @param {"system" | "vault"} pathMode Active path mode.
 * @param {boolean} caseInsensitive Whether sibling names fold to lowercase.
 * @param {AbortSignal} modalSignal Modal abort signal.
 * @param {AbortSignal | null | undefined} lifecycleSignal Optional plugin lifecycle abort signal.
 * @returns {Promise<{ incomplete: boolean }>}
 */
async function probeExistingSiblings(
    adapter,
    parentDirs,
    targetMap,
    pathMode,
    caseInsensitive,
    modalSignal,
    lifecycleSignal
) {
    let incomplete = false;
    if (typeof adapter?.listDirectory !== "function" || parentDirs.length === 0) {
        return { incomplete };
    }
    for (let offset = 0; offset < parentDirs.length; offset += MAX_SIBLING_PROBE_CONCURRENCY) {
        if (modalSignal.aborted || lifecycleSignal?.aborted) {
            return { incomplete };
        }
        const chunk = parentDirs.slice(offset, offset + MAX_SIBLING_PROBE_CONCURRENCY);
        const results = await Promise.all(
            chunk.map(async (dirPath) => {
                try {
                    const listing = await adapter.listDirectory(dirPath, { includeHidden: true });
                    return {
                        dirPath,
                        entries: Array.isArray(listing?.entries) ? listing.entries : [],
                        incomplete: Boolean(listing?.truncated),
                    };
                } catch {
                    return { dirPath, entries: [], incomplete: true };
                }
            })
        );
        if (modalSignal.aborted || lifecycleSignal?.aborted) {
            return { incomplete };
        }
        for (const result of results) {
            if (result.incomplete) {
                incomplete = true;
            }
            const parentKey = normalizePathCompareKey(result.dirPath, pathMode);
            let bucket = targetMap.get(parentKey);
            if (!bucket) {
                bucket = new Set();
                targetMap.set(parentKey, bucket);
            }
            for (const entry of result.entries) {
                if (typeof entry?.name === "string" && entry.name.length > 0) {
                    bucket.add(caseInsensitive ? entry.name.toLowerCase() : entry.name);
                }
            }
        }
    }
    return { incomplete };
}

function renderPlanBanner(documentObject, components, bannerHost, plan, probingSiblings, siblingsIncomplete) {
    if (probingSiblings) {
        bannerHost.replaceChildren();
        bannerHost.hidden = true;
        return;
    }
    if (plan.summaryError !== null) {
        bannerHost.replaceChildren(
            components.createBanner(documentObject, { message: plan.summaryError, tone: "danger" })
        );
        bannerHost.hidden = false;
        return;
    }
    if (plan.changedCount === 0) {
        bannerHost.replaceChildren(
            components.createBanner(documentObject, { message: "No names would change.", tone: "info" })
        );
        bannerHost.hidden = false;
        return;
    }
    if (siblingsIncomplete) {
        bannerHost.replaceChildren(
            components.createBanner(documentObject, {
                message: "Folder listing is incomplete; collisions with unlisted files are checked when renaming.",
                tone: "warn",
            })
        );
        bannerHost.hidden = false;
        return;
    }
    bannerHost.replaceChildren();
    bannerHost.hidden = true;
}

function renderPreviewRows(documentObject, dom, scope, previewList, previewMore, items) {
    const visibleItems = selectPreviewRows(items, MAX_PREVIEW_ROWS);
    const fragment = documentObject.createDocumentFragment();

    for (const item of visibleItems) {
        const rowChildren = [
            dom.createElement(documentObject, "span", {
                className: scope.className("batch-rename-old"),
                textContent: item.originalName,
                title: item.originalName,
            }),
            dom.createElement(documentObject, "span", {
                attrs: { "aria-hidden": "true" },
                className: scope.className("batch-rename-arrow"),
                textContent: "→",
            }),
            dom.createElement(documentObject, "span", {
                className: scope.className("batch-rename-new"),
                textContent: item.newName.length > 0 ? item.newName : "(empty)",
                title: item.newName,
            }),
        ];
        if (item.error !== null) {
            rowChildren.push(
                dom.createElement(documentObject, "span", {
                    className: scope.className("batch-rename-row-error"),
                    textContent: item.error,
                    title: item.error,
                })
            );
        }
        fragment.appendChild(
            dom.createElement(documentObject, "div", {
                attrs: {
                    "data-sf-batch-preview-row": "true",
                    "data-sf-batch-status": item.status,
                    role: "listitem",
                },
                children: rowChildren,
                className: scope.className("batch-rename-row"),
            })
        );
    }

    previewList.replaceChildren(fragment);
    if (items.length > visibleItems.length) {
        previewMore.textContent = `Showing ${visibleItems.length} of ${items.length} items (all ${items.length} validated).`;
        previewMore.hidden = false;
    } else {
        previewMore.textContent = "";
        previewMore.hidden = true;
    }
}

function seedExistingSiblingsFromPane(paneEntries, pathMode, caseInsensitive) {
    /** @type {Map<string, Set<string>>} */
    const map = new Map();
    if (!Array.isArray(paneEntries)) {
        return map;
    }
    for (const entry of paneEntries) {
        if (typeof entry?.path !== "string" || typeof entry?.name !== "string" || entry.name.length === 0) {
            continue;
        }
        const parentDir = getParentPath(entry.path, pathMode) ?? "";
        const parentKey = normalizePathCompareKey(parentDir, pathMode);
        let bucket = map.get(parentKey);
        if (!bucket) {
            bucket = new Set();
            map.set(parentKey, bucket);
        }
        bucket.add(caseInsensitive ? entry.name.toLowerCase() : entry.name);
    }
    return map;
}

function selectPreviewRows(items, limit) {
    if (items.length <= limit) {
        return [...items];
    }
    /** @type {Array<import("../ops/file_browser_batch_rename.js").BatchRenamePreviewItem>} */
    const prioritized = [];
    for (const item of items) {
        if (item.status === "error") {
            prioritized.push(item);
            if (prioritized.length >= limit) {
                return prioritized;
            }
        }
    }
    for (const item of items) {
        if (item.status !== "error") {
            prioritized.push(item);
            if (prioritized.length >= limit) {
                return prioritized;
            }
        }
    }
    return prioritized;
}

/**
 * @typedef {{
 *   adapter: Partial<import("../adapters/fs_adapter.js").ExplorerFsAdapter>,
 *   documentObject: Document,
 *   entries: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   lifecycleSignal?: AbortSignal,
 *   overlays: UiOverlayService,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 * }} BatchRenameModalOptions
 */
