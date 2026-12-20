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
} from "./file_browser_model.js";
import { buildStubEntry } from "./file_browser_transfer.js";
import { getFirstElementChild } from "./file_browser_ui_helpers.js";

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
 * Copies `text` via Stratomicon's `shell.copyText` (preferred) or `navigator.clipboard.writeText`.
 * @param {{
 *   globalObject: Record<string, unknown> | undefined,
 *   lifecycleSignal: AbortSignal,
 *   notifyStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void,
 *   shell?: Partial<ShellPluginApi> | null,
 *   text: string,
 * }} options Clipboard copy options.
 * @returns {Promise<void>}
 */
export async function copyPathText(options) {
    const { globalObject, lifecycleSignal, notifyStatus, shell, text } = options;
    if (typeof shell?.copyText === "function") {
        try {
            const copied = await shell.copyText(text);
            if (!lifecycleSignal.aborted) {
                notifyStatus(
                    copied ? `Copied path: ${text}` : "Clipboard is unavailable in this environment.",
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
        notifyStatus("Clipboard is unavailable in this environment.", "warn");
        return;
    }
    try {
        await navigatorRecord.clipboard.writeText(text);
        if (!lifecycleSignal.aborted) {
            notifyStatus(`Copied path: ${text}`, "info");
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
 * @returns {{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }}
 */
export function createMoveUndoAction(adapter, movedRecords, targetDir) {
    return {
        label: `move ${movedRecords.length} item(s)`,
        redo: async () => {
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
            if (!lifecycleSignal.aborted) {
                notifyStatus(formatPluginError(error), "error");
                if (readHistoryEpoch(state) === expectedEpoch) {
                    await refreshAllPanes();
                }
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
        const normalized = normalizePathForCompare(candidate, "system");
        const compareKey = WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized) ? normalized.toLowerCase() : normalized;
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
 * Opens the `Space` Quick Preview modal rendering `renderDetailsInspector` and live Open With controls.
 * @param {{
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   entry: import("./fs_adapter.js").ExplorerEntry,
 *   lifecycleSignal: AbortSignal,
 *   onOpenEntry: (paneId: ViewportPaneId, entry: import("./fs_adapter.js").ExplorerEntry, appId: string | null) => Promise<void>,
 *   overlays: UiOverlayService,
 *   paneId: ViewportPaneId,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} options Quick Preview dependencies.
 */
export function openEntryPreviewModal(options) {
    const { adapter, documentObject, entry, lifecycleSignal, onOpenEntry, overlays, paneId, state } = options;
    /** @type {{ close: () => void } | null} */
    let modalHandle = null;
    modalHandle = overlays.showCustomModal({
        body(container) {
            const previewAbort = new AbortController();
            const initialApps =
                state.panes[paneId].openWithAppsPath === entry.path ? state.panes[paneId].openWithApps : [];

            const renderPreviewBody = (apps) => {
                renderDetailsInspector(documentObject, state.ui, container, {
                    capabilities: state.capabilities,
                    openWithApps: apps,
                    selectedEntries: [entry],
                });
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
                    () => {
                        const selectedApp = apps.find((app) => app.id === selectElement.value) ?? null;
                        const labelNode = openButton ? getFirstElementChild(openButton) : null;
                        if (labelNode && selectedApp) {
                            labelNode.textContent = `Open with ${selectedApp.name}`;
                        }
                    },
                    { signal: previewAbort.signal }
                );
                openButton?.addEventListener(
                    "click",
                    () => {
                        if (entry.trashId !== null) {
                            return;
                        }
                        const chosenAppId =
                            selectElement &&
                            typeof selectElement.value === "string" &&
                            selectElement.value.length > 0
                                ? selectElement.value
                                : null;
                        modalHandle?.close();
                        void onOpenEntry(paneId, entry, chosenAppId);
                    },
                    { signal: previewAbort.signal }
                );
            };

            renderPreviewBody(initialApps);
            if (
                initialApps.length === 0 &&
                !entry.isDir &&
                entry.trashId === null &&
                state.capabilities.canOpenWith
            ) {
                void adapter
                    .listOpenWithApps(entry.path)
                    .then((loadedApps) => {
                        if (!previewAbort.signal.aborted && !lifecycleSignal.aborted && loadedApps.length > 0) {
                            renderPreviewBody(loadedApps);
                        }
                    })
                    .catch(() => {});
            }
            return () => previewAbort.abort();
        },
        title: entry.name,
        width: "md",
    });
}

/**
 * Resolves known sibling entry names for `parentDir` from expanded tree children or active pane entries.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Active pane runtime state.
 * @param {string} parentDir Target parent directory path.
 * @param {string} tabDir Active tab root directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @returns {Array<string>}
 */
export function resolveSiblingNamesForDir(paneState, parentDir, tabDir, mode) {
    const expanded = paneState.expandedChildren?.get(parentDir);
    if (Array.isArray(expanded)) {
        return expanded.map((item) => item.name);
    }
    if (normalizePathForCompare(parentDir, mode) === normalizePathForCompare(tabDir, mode)) {
        return paneState.entries.map((item) => item.name);
    }
    const normalizedParent = normalizePathForCompare(parentDir, mode);
    const matching = [];
    for (const item of paneState.entries) {
        const itemParent = getParentPath(item.path, mode) ?? "";
        if (normalizePathForCompare(itemParent, mode) === normalizedParent) {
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
 * @typedef {{
 *   label: string,
 *   redo: () => Promise<void>,
 *   undo: () => Promise<void>,
 * }} UndoHistoryEntry
 */
