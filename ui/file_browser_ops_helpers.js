// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Undo/redo history controller, Quick Preview modal renderer, chunked external-drop statting,
 * and pure validation/grouping helpers shared by `file_browser_ops.js`.
 */

import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import {
    extractBasename,
    formatPluginError,
    getParentPath,
    isSafeSingleSegment,
    isSafeSystemPath,
    normalizePathForCompare,
    stripControlCharacters,
} from "./file_browser_model.js";
import { buildStubEntry } from "./file_browser_transfer.js";
import { getFirstElementChild } from "./file_browser_ui_helpers.js";

const MAX_COPIED_STATUS_CHARS = 240;
const MAX_STAT_CONCURRENCY = 16;
const MAX_UNDO_HISTORY = 30;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:\//;

/**
 * Appends a self-target skip warning suffix and escalates non-error notices to `"warn"` when needed.
 * @param {{ message: string, tone: string }} notice Base transfer status notice.
 * @param {number} selfTargetCount Count of entries targeting themselves or a descendant.
 * @returns {{ message: string, tone: string }}
 */
export function appendSelfTargetWarning(notice, selfTargetCount) {
    if (selfTargetCount <= 0) {
        return notice;
    }
    const suffix =
        selfTargetCount === 1
            ? "skipped 1 item targeting itself"
            : `skipped ${selfTargetCount} items targeting themselves`;
    const baseMessage = notice.message.endsWith(".") ? notice.message.slice(0, -1) : notice.message;
    return {
        message: `${baseMessage} (${suffix}).`,
        tone: notice.tone === "error" ? "error" : "warn",
    };
}

/**
 * Collects sibling entry names belonging directly to `targetDir` into a `Set<string>`.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Pane directory entries.
 * @param {string} targetDir Target directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {boolean} caseInsensitive Whether names are compared case-insensitively.
 * @returns {Set<string>}
 */
export function buildDirectSiblingNameSet(entries, targetDir, mode, caseInsensitive) {
    const normalizedTarget = normalizeCompareKey(targetDir, mode);
    const directChildren = entries.filter((item) => {
        if (typeof item?.path !== "string") {
            return false;
        }
        const itemParent = getParentPath(item.path, mode) ?? "";
        return normalizeCompareKey(itemParent, mode) === normalizedTarget;
    });
    return buildSiblingNameSet(directChildren, caseInsensitive);
}

/**
 * Indexes entry names by normalized parent directory path in a single `O(N)` pass.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Pane entries.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Map<string, Array<string>>}
 */
export function buildEntriesByParentIndex(entries, mode) {
    /** @type {Map<string, Array<string>>} */
    const index = new Map();
    for (const item of entries) {
        if (typeof item?.path !== "string" || typeof item?.name !== "string" || item.name.length === 0) {
            continue;
        }
        const itemParent = getParentPath(item.path, mode) ?? "";
        const normalizedParent = normalizeCompareKey(itemParent, mode);
        let names = index.get(normalizedParent);
        if (!names) {
            names = [];
            index.set(normalizedParent, names);
        }
        names.push(item.name);
    }
    return index;
}

/**
 * Collects sibling entry names into a `Set<string>`, optionally folded to lowercase.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Directory entries.
 * @param {boolean} caseInsensitive Whether names are compared case-insensitively.
 * @returns {Set<string>}
 */
export function buildSiblingNameSet(entries, caseInsensitive) {
    const names = new Set();
    for (const item of entries) {
        if (typeof item?.name === "string" && item.name.length > 0) {
            names.add(caseInsensitive ? item.name.toLowerCase() : item.name);
        }
    }
    return names;
}

/**
 * Extracts, sanitizes, deduplicates, and bounds clipboard-safe paths from one or more entries.
 * @param {import("./fs_adapter.js").ExplorerEntry | ReadonlyArray<import("./fs_adapter.js").ExplorerEntry> | null | undefined} entryOrEntries Entry or entry list.
 * @param {{ homeLabel: string, maxPathChars: number, maxPaths: number, maxTextChars: number }} options Copy bounds and root label.
 * @returns {Array<string>}
 */
export function collectCopyPaths(entryOrEntries, options) {
    const { homeLabel, maxPathChars, maxPaths, maxTextChars } = options;
    const entries = normalizeCopyPathEntries(entryOrEntries);
    /** @type {Array<string>} */
    const resolvedPaths = [];
    /** @type {Set<string>} */
    const seenPaths = new Set();
    let totalChars = 0;
    for (const entry of entries) {
        if (resolvedPaths.length >= maxPaths) {
            break;
        }
        const candidate = resolveEntryCopyPath(entry, homeLabel, maxPathChars);
        if (candidate.length === 0 || seenPaths.has(candidate)) {
            continue;
        }
        const nextLength = resolvedPaths.length === 0 ? candidate.length : totalChars + 1 + candidate.length;
        if (nextLength > maxTextChars) {
            break;
        }
        seenPaths.add(candidate);
        resolvedPaths.push(candidate);
        totalChars = nextLength;
    }
    return resolvedPaths;
}

/**
 * Copies `text` via Stratomicon's `shell.copyText` (preferred) or `navigator.clipboard.writeText`.
 * @param {{
 *   globalObject: Record<string, unknown> | undefined,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   shell?: Partial<ShellPluginApi> | null,
 *   successMessage?: string,
 *   text: string,
 * }} options Clipboard copy options.
 * @returns {Promise<void>}
 */
export async function copyPathText(options) {
    const { globalObject, lifecycleSignal, notifyStatus, shell, successMessage, text } = options;
    if (lifecycleSignal.aborted) {
        return;
    }
    const rawMessage =
        typeof successMessage === "string" && successMessage.length > 0
            ? successMessage
            : `Copied path: ${text}`;
    const copiedMessage = stripControlCharacters(rawMessage, MAX_COPIED_STATUS_CHARS).trim() || "Copied path.";
    if (typeof shell?.copyText === "function") {
        try {
            const copied = await shell.copyText(text);
            if (!lifecycleSignal.aborted) {
                notifyStatus(
                    copied ? copiedMessage : "Clipboard is unavailable in this environment.",
                    copied ? "info" : "warn"
                );
            }
        } catch (error) {
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
            }
        }
        return;
    }
    const navigatorRecord = /** @type {Record<string, any> | undefined} */ (globalObject?.navigator);
    if (typeof navigatorRecord?.clipboard?.writeText !== "function") {
        if (!lifecycleSignal.aborted) {
            notifyStatus("Clipboard is unavailable in this environment.", "warn");
        }
        return;
    }
    try {
        await navigatorRecord.clipboard.writeText(text);
        if (!lifecycleSignal.aborted) {
            notifyStatus(copiedMessage, "info");
        }
    } catch (error) {
        if (!lifecycleSignal.aborted) {
            notifyStatus(formatPluginError(error), "error");
        }
    }
}

/**
 * Builds the Undo/Redo history record for a move batch, grouping Undo moves by unique `parentDir`.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ReadonlyArray<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
 * @param {string} targetDir Original transfer target directory.
 * @param {() => boolean} [shouldContinue] Optional abort/epoch guard checked before each transfer batch.
 * @returns {{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }}
 */
export function createMoveUndoAction(adapter, movedRecords, targetDir, shouldContinue) {
    return {
        label: `move ${movedRecords.length} item(s)`,
        redo: async () => {
            if (typeof shouldContinue === "function" && !shouldContinue()) {
                return;
            }
            const result = await adapter.moveEntries(
                movedRecords.map((item) => item.entry),
                targetDir,
                { conflictPolicy: "fail" }
            );
            assertTransferBatchSucceeded(result, "Redo move");
        },
        undo: async () => {
            const groupsByParent = groupMovedRecordsByParent(movedRecords);
            for (const [parentDir, group] of groupsByParent) {
                if (typeof shouldContinue === "function" && !shouldContinue()) {
                    return;
                }
                const result = await adapter.moveEntries(group, parentDir, {
                    conflictPolicy: "fail",
                });
                assertTransferBatchSucceeded(result, "Undo move");
            }
        },
    };
}

/**
 * Creates a bounded, re-entrancy-safe, vault-epoch-guarded undo/redo stack controller.
 * @param {{
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   refreshAllPanes: () => Promise<void>,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} deps Undo controller dependencies.
 * @returns {{
 *   createToastUndoHandler: (expectedAction: UndoHistoryEntry) => () => void,
 *   pushUndoAction: (action: UndoHistoryEntry) => void,
 *   runRedo: () => Promise<void>,
 *   runUndo: () => Promise<void>,
 * }}
 */
export function createUndoHistoryController(deps) {
    const { lifecycleSignal, notifyStatus, refreshAllPanes, state } = deps;
    let undoInProgress = false;

    /** @param {"redo" | "undo"} direction */
    const runHistoryStep = async (direction) => {
        if (undoInProgress || lifecycleSignal.aborted) {
            return;
        }
        const sourceStack = direction === "undo" ? state.undoStack : state.redoStack;
        const targetStack = direction === "undo" ? state.redoStack : state.undoStack;
        const action = sourceStack.pop();
        if (!action) {
            return;
        }
        const expectedEpoch = readHistoryEpoch(state);
        undoInProgress = true;
        try {
            await (direction === "undo" ? action.undo() : action.redo());
            if (lifecycleSignal.aborted || readHistoryEpoch(state) !== expectedEpoch) {
                return;
            }
            pushBoundedHistory(targetStack, action);
            notifyStatus(`${direction === "undo" ? "Undid" : "Redid"} ${action.label}.`, "info");
            await refreshAllPanes();
        } catch (error) {
            if (!lifecycleSignal.aborted && readHistoryEpoch(state) === expectedEpoch) {
                notifyStatus(formatPluginError(error), "error");
                await refreshAllPanes();
            }
        } finally {
            undoInProgress = false;
        }
    };

    const runUndo = () => runHistoryStep("undo");
    const runRedo = () => runHistoryStep("redo");

    return {
        createToastUndoHandler(expectedAction) {
            return () => {
                if (
                    !undoInProgress &&
                    state.undoStack.length > 0 &&
                    state.undoStack[state.undoStack.length - 1] === expectedAction
                ) {
                    void runUndo();
                }
            };
        },
        pushUndoAction(action) {
            pushBoundedHistory(state.undoStack, action);
            state.redoStack.length = 0;
        },
        runRedo,
        runUndo,
    };
}

/**
 * Validates and deduplicates external desktop drop paths using normalized path comparison keys.
 * @param {ReadonlyArray<string>} rawPaths Raw dropped paths.
 * @returns {Array<string>}
 */
export function deduplicateValidSystemPaths(rawPaths) {
    const seen = new Set();
    const unique = [];
    for (const candidate of rawPaths) {
        if (!isSafeSystemPath(candidate)) {
            continue;
        }
        const compareKey = normalizeCompareKey(candidate, "system");
        if (!seen.has(compareKey)) {
            seen.add(compareKey);
            unique.push(candidate);
        }
    }
    return unique;
}

/**
 * Returns a fresh empty transfer execution summary object.
 * @returns {{ cancelled: boolean, failed: Array<SystemFsBatchOutcome>, outcomes: Array<SystemFsBatchOutcome>, skipped: Array<SystemFsBatchOutcome>, succeeded: Array<SystemFsBatchOutcome> }}
 */
export function emptyTransferResult() {
    return { cancelled: false, failed: [], outcomes: [], skipped: [], succeeded: [] };
}

/**
 * Formats the bounded status toast for copied path(s), truncating long single-path previews.
 * @param {ReadonlyArray<string>} resolvedPaths Non-empty sanitized paths copied to clipboard.
 * @param {number} maxToastChars Maximum status toast character length.
 * @returns {string}
 */
export function formatCopyPathToast(resolvedPaths, maxToastChars) {
    if (resolvedPaths.length > 1) {
        return `Copied ${resolvedPaths.length} paths.`;
    }
    const raw = `Copied path: ${resolvedPaths[0]}`;
    if (raw.length <= maxToastChars) {
        return raw;
    }
    return maxToastChars > 3 ? `${raw.slice(0, maxToastChars - 3)}...` : raw.slice(0, Math.max(0, maxToastChars));
}

/**
 * Groups entries by their parent directory path (falling back to `fallbackDir` when parent is null).
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} entries Entries to group.
 * @param {string} fallbackDir Active tab directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
export function groupEntriesByParentDir(entries, fallbackDir, mode) {
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const groups = new Map();
    for (const entry of entries) {
        const parentDir = getParentPath(entry.path, mode) ?? fallbackDir;
        let bucket = groups.get(parentDir);
        if (!bucket) {
            bucket = [];
            groups.set(parentDir, bucket);
        }
        bucket.push(entry);
    }
    return groups;
}

/**
 * Merges base sibling names with names from a fresh directory listing without case-insensitive duplicates.
 * @param {ReadonlyArray<string>} baseNames Known sibling names.
 * @param {ReadonlyArray<{ name?: unknown }>} listedEntries Freshly listed directory entries.
 * @returns {Array<string>}
 */
export function mergeSiblingNames(baseNames, listedEntries) {
    /** @type {Array<string>} */
    const merged = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const name of baseNames) {
        const key = name.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(name);
        }
    }
    for (const entry of listedEntries) {
        if (typeof entry?.name === "string" && entry.name.length > 0) {
            const key = entry.name.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(entry.name);
            }
        }
    }
    return merged;
}

/**
 * Opens the `Space` Quick Preview modal rendering `renderDetailsInspector` and live Open With controls.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 */
export function openEntryPreviewModal(options) {
    /** @type {{ close: () => void } | null} */
    let modalHandle = null;
    modalHandle = options.overlays.showCustomModal({
        body: (container) => mountPreviewModalBody(options, container, () => modalHandle?.close()),
        title: options.entry.name,
        width: "md",
    });
}

/**
 * Resolves known sibling entry names for `parentDir` from expanded tree children, a pre-built parent index, or pane entries.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Active pane runtime state.
 * @param {string} parentDir Target parent directory path.
 * @param {string} tabDir Active tab root directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {Map<string, Array<string>> | null} [entriesByParent] Optional pre-indexed parent-to-names map.
 * @returns {Array<string>}
 */
export function resolveSiblingNamesForDir(paneState, parentDir, tabDir, mode, entriesByParent = null) {
    const expanded = paneState.expandedChildren?.get(parentDir);
    if (Array.isArray(expanded)) {
        return expanded.map((item) => item.name);
    }
    const normalizedParent = normalizeCompareKey(parentDir, mode);
    if (entriesByParent instanceof Map) {
        return [...(entriesByParent.get(normalizedParent) ?? [])];
    }
    if (normalizedParent === normalizeCompareKey(tabDir, mode)) {
        return paneState.entries.map((item) => item.name);
    }
    const matching = [];
    for (const item of paneState.entries) {
        const itemParent = getParentPath(item.path, mode) ?? "";
        if (normalizeCompareKey(itemParent, mode) === normalizedParent) {
            matching.push(item.name);
        }
    }
    return matching;
}

/**
 * Stats validated external drop paths in chunks of `MAX_STAT_CONCURRENCY`, checking `lifecycleSignal` between chunks.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<string>} paths Deduplicated safe system paths.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @returns {Promise<Array<import("./fs_adapter.js").ExplorerEntry> | null>}
 */
export async function statPathsInChunks(adapter, paths, lifecycleSignal) {
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const dropEntries = [];
    for (let offset = 0; offset < paths.length; offset += MAX_STAT_CONCURRENCY) {
        if (lifecycleSignal.aborted) {
            return null;
        }
        const chunk = paths.slice(offset, offset + MAX_STAT_CONCURRENCY);
        const resolvedChunk = await Promise.all(
            chunk.map((sourcePath) => statSingleDropPath(adapter, sourcePath))
        );
        if (lifecycleSignal.aborted) {
            return null;
        }
        dropEntries.push(...resolvedChunk);
    }
    return dropEntries;
}

/**
 * Validates a new file or folder name segment and rejects existing sibling collisions when creating files.
 * @param {unknown} rawValue Raw prompt input.
 * @param {boolean} isFile True when creating a file (guards against overwriting existing siblings).
 * @param {ReadonlySet<string>} existingNames Existing sibling name set.
 * @param {boolean} caseInsensitive Whether sibling lookup folds case.
 * @returns {string | null}
 */
export function validateCreateCandidate(rawValue, isFile, existingNames, caseInsensitive) {
    const candidate = String(rawValue ?? "").trim();
    if (!isSafeSingleSegment(candidate)) {
        return isFile
            ? "Enter a valid file name without slashes or traversal."
            : "Enter a valid folder name without slashes or traversal.";
    }
    if (isFile && existingNames.has(caseInsensitive ? candidate.toLowerCase() : candidate)) {
        return `"${candidate}" already exists in this folder.`;
    }
    return null;
}

/**
 * Throws a descriptive Error when an Undo or Redo batch transfer fails or moves zero entries.
 * @param {import("./fs_adapter.js").TransferBatchResult | null | undefined} result Adapter batch result.
 * @param {string} actionLabel Human-readable label (`"Undo move"` or `"Redo move"`).
 */
function assertTransferBatchSucceeded(result, actionLabel) {
    if (!result || !Array.isArray(result.failed) || !Array.isArray(result.succeeded)) {
        return;
    }
    if (result.failed.length > 0) {
        const reason = result.failed[0]?.errorCode ?? "operation_failed";
        throw new Error(`${actionLabel} failed (${reason}).`);
    }
    if (result.succeeded.length === 0) {
        throw new Error(`${actionLabel} failed (no items moved).`);
    }
}

/**
 * Wires the Open With selector and primary open button inside the Quick Preview modal.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {ReadonlyArray<SystemAppInfo>} apps Available Open With apps.
 * @param {AbortSignal} previewSignal Modal-scoped abort signal.
 * @param {() => void} closeModal Callback closing the active modal.
 */
function bindPreviewModalControls(options, container, apps, previewSignal, closeModal) {
    const { entry, onOpenEntry, paneId } = options;
    const selectElement = /** @type {HTMLSelectElement | null} */ (
        container.querySelector("[data-sf-opens-with]")
    );
    const openButton = /** @type {HTMLButtonElement | null} */ (
        container.querySelector("[data-sf-inspector-open]")
    );
    if (openButton && entry.trashId !== null) {
        openButton.disabled = true;
    }
    selectElement?.addEventListener(
        "change",
        () => syncPreviewOpenButtonLabel(openButton, apps, selectElement.value, Boolean(options.useFileHandling)),
        { signal: previewSignal }
    );
    openButton?.addEventListener(
        "click",
        () => handlePreviewOpenClick(entry, paneId, selectElement, closeModal, onOpenEntry),
        { signal: previewSignal }
    );
}

/**
 * Groups verified moved records by original `parentDir`, remapping each entry's `path` to `movedPath`.
 * @param {ReadonlyArray<{ entry: import("./fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
 * @returns {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>}
 */
function groupMovedRecordsByParent(movedRecords) {
    /** @type {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} */
    const groups = new Map();
    for (const item of movedRecords) {
        let bucket = groups.get(item.parentDir);
        if (!bucket) {
            bucket = [];
            groups.set(item.parentDir, bucket);
        }
        bucket.push({ ...item.entry, path: item.movedPath });
    }
    return groups;
}

/**
 * Handles clicking the primary Open button inside Quick Preview for non-trashed entries.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @param {HTMLSelectElement | null} selectElement Optional Open With app selector.
 * @param {() => void} closeModal Callback closing the active modal.
 * @param {PreviewModalOptions["onOpenEntry"]} onOpenEntry Open handler.
 */
function handlePreviewOpenClick(entry, paneId, selectElement, closeModal, onOpenEntry) {
    if (entry.trashId !== null) {
        return;
    }
    const chosenAppId =
        selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
            ? selectElement.value
            : null;
    closeModal();
    void onOpenEntry(paneId, entry, chosenAppId);
}

/**
 * Lazily fetches Open With applications for the Quick Preview modal and re-renders when still open.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {string} entryPath Previewed file path.
 * @param {AbortSignal} previewSignal Modal-scoped abort signal.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @param {(apps: ReadonlyArray<SystemAppInfo>) => void} renderBody Modal re-render callback.
 */
async function loadPreviewOpenWithApps(adapter, entryPath, previewSignal, lifecycleSignal, renderBody) {
    const loadedApps = await adapter.listOpenWithApps(entryPath).catch(() => []);
    if (!previewSignal.aborted && !lifecycleSignal.aborted && loadedApps.length > 0) {
        renderBody(loadedApps);
    }
}

/**
 * Mounts the Quick Preview inspector body, binds Open With controls, and lazily loads desktop apps.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {() => void} closeModal Callback closing the active modal.
 * @returns {() => void}
 */
function mountPreviewModalBody(options, container, closeModal) {
    const { adapter, documentObject, entry, lifecycleSignal, paneId, state } = options;
    const previewAbort = new AbortController();
    const initialApps =
        state.panes[paneId].openWithAppsPath === entry.path ? state.panes[paneId].openWithApps : [];
    const renderBody = (apps) => {
        renderDetailsInspector(documentObject, state.ui, container, {
            capabilities: state.capabilities,
            openWithApps: apps,
            selectedEntries: [entry],
            useFileHandling: Boolean(options.useFileHandling),
        });
        bindPreviewModalControls(options, container, apps, previewAbort.signal, closeModal);
    };
    renderBody(initialApps);
    if (shouldFetchPreviewApps(initialApps, entry, state.capabilities)) {
        void loadPreviewOpenWithApps(adapter, entry.path, previewAbort.signal, lifecycleSignal, renderBody);
    }
    return () => previewAbort.abort();
}

/**
 * Normalizes a path for equality checks, folding Windows drive paths case-insensitively.
 * @param {string} rawPath Candidate path.
 * @param {"system" | "vault"} mode Path mode.
 * @returns {string}
 */
function normalizeCompareKey(rawPath, mode) {
    const normalized = normalizePathForCompare(rawPath, mode);
    return mode === "system" && WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized)
        ? normalized.toLowerCase()
        : normalized;
}

/**
 * Normalizes a single entry or entry list into a list of plain entry objects.
 * @param {import("./fs_adapter.js").ExplorerEntry | ReadonlyArray<import("./fs_adapter.js").ExplorerEntry> | null | undefined} entryOrEntries Entry or entry list.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
function normalizeCopyPathEntries(entryOrEntries) {
    if (Array.isArray(entryOrEntries)) {
        return entryOrEntries.filter((entry) => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry));
    }
    if (entryOrEntries && typeof entryOrEntries === "object") {
        return [/** @type {import("./fs_adapter.js").ExplorerEntry} */ (entryOrEntries)];
    }
    return [];
}

/**
 * Pushes a history entry onto `stack` while enforcing `MAX_UNDO_HISTORY`.
 * @param {Array<UndoHistoryEntry>} stack Target history stack.
 * @param {UndoHistoryEntry} action History record.
 */
function pushBoundedHistory(stack, action) {
    stack.push(action);
    if (stack.length > MAX_UNDO_HISTORY) {
        stack.splice(0, stack.length - MAX_UNDO_HISTORY);
    }
}

/**
 * Reads the current vault/history invalidation epoch from `state` when present.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Runtime explorer state.
 * @returns {number}
 */
function readHistoryEpoch(state) {
    const record = /** @type {{ historyEpoch?: unknown }} */ (state);
    return typeof record.historyEpoch === "number" && Number.isFinite(record.historyEpoch)
        ? record.historyEpoch
        : 0;
}

/**
 * Resolves and sanitizes one entry's clipboard path, ignoring malformed entries without a valid path string.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Candidate entry.
 * @param {string} homeLabel Root label used only for a genuine empty-path Vault root folder.
 * @param {number} maxPathChars Maximum single path length.
 * @returns {string}
 */
function resolveEntryCopyPath(entry, homeLabel, maxPathChars) {
    if (
        typeof entry.trashId === "string" &&
        entry.trashId.length > 0 &&
        typeof entry.originalPath === "string" &&
        entry.originalPath.length > 0
    ) {
        const cleanedOrigin = stripControlCharacters(entry.originalPath, maxPathChars).trim();
        if (cleanedOrigin.length > 0) {
            return cleanedOrigin;
        }
    }
    if (typeof entry.path !== "string") {
        return "";
    }
    if (entry.path === "" && entry.isDir === true) {
        return stripControlCharacters(homeLabel, maxPathChars).trim();
    }
    return stripControlCharacters(entry.path, maxPathChars).trim();
}

/**
 * Returns true when Quick Preview should lazily load desktop Open With apps for `entry`.
 * @param {ReadonlyArray<SystemAppInfo>} initialApps Cached apps already present on pane state.
 * @param {import("./fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @returns {boolean}
 */
function shouldFetchPreviewApps(initialApps, entry, capabilities) {
    return initialApps.length === 0 && !entry.isDir && entry.trashId === null && capabilities.canOpenWith;
}

/**
 * Stats a single dropped system path or constructs a safe fallback stub entry.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {string} sourcePath Validated system path.
 * @returns {Promise<import("./fs_adapter.js").ExplorerEntry>}
 */
async function statSingleDropPath(adapter, sourcePath) {
    const statted = await adapter.statPath(sourcePath).catch(() => null);
    if (statted) {
        return statted;
    }
    return buildStubEntry(sourcePath, extractBasename(sourcePath) || sourcePath, false);
}

/**
 * Updates the Quick Preview open button label to match the newly chosen Open With app.
 * @param {HTMLButtonElement | null} openButton Primary open button.
 * @param {ReadonlyArray<SystemAppInfo>} apps Available Open With apps.
 * @param {string} selectedAppId Currently selected app identifier.
 * @param {boolean} [useFileHandling] True when default empty option uses Stratomicon File handling.
 */
function syncPreviewOpenButtonLabel(openButton, apps, selectedAppId, useFileHandling = false) {
    const selectedApp = apps.find((app) => app.id === selectedAppId) ?? null;
    const labelNode = openButton ? getFirstElementChild(openButton) : null;
    if (!labelNode) {
        return;
    }
    if (selectedApp) {
        labelNode.textContent = `Open with ${selectedApp.name}`;
    } else if (useFileHandling) {
        labelNode.textContent = "Open";
    }
}

/**
 * @typedef {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   lifecycleSignal: AbortSignal,
 *   onOpenEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry, appId: string | null) => Promise<void>,
 *   overlays: UiOverlayService,
 *   paneId: ViewportPaneId,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 *   useFileHandling?: boolean,
 * }} PreviewModalOptions
 */

/**
 * @typedef {{
 *   label: string,
 *   redo: () => Promise<void>,
 *   undo: () => Promise<void>,
 * }} UndoHistoryEntry
 */
