// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Undo/redo history controller, Quick Preview modal renderer, chunked external-drop statting,
 * and pure validation/grouping helpers shared by `file_browser_ops.js`.
 */

import { boundOpenSiblingPaths, formatPluginError } from "../domain/file_browser_formatters.js";
import {
    isSafeSingleSegment,
    isStrictAbsoluteSystemPath,
    stripControlCharacters,
} from "../domain/file_browser_path_security.js";
import { extractBasename, getParentPath, normalizePathCompareKey } from "../domain/file_browser_paths.js";
import { classifyFileCategory } from "../domain/file_browser_sort.js";
import { hydrateTransferCandidates } from "../domain/file_browser_transfer_codec.js";
import { getFirstElementChild } from "../domain/file_browser_ui_helpers.js";
import { disposeInspectorThumbnails, renderDetailsInspector } from "../views/file_browser_inspector_view.js";

const MAX_COPIED_STATUS_CHARS = 240;
const MAX_STAT_CONCURRENCY = 16;
const MAX_UNDO_HISTORY = 30;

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
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Pane directory entries.
 * @param {string} targetDir Target directory path.
 * @param {"system" | "vault"} mode Active filesystem mode.
 * @param {boolean} caseInsensitive Whether names are compared case-insensitively.
 * @returns {Set<string>}
 */
export function buildDirectSiblingNameSet(entries, targetDir, mode, caseInsensitive) {
    const normalizedTarget = normalizePathCompareKey(targetDir, mode);
    const directChildren = entries.filter((item) => {
        if (typeof item?.path !== "string") {
            return false;
        }
        const itemParent = getParentPath(item.path, mode) ?? "";
        return normalizePathCompareKey(itemParent, mode) === normalizedTarget;
    });
    return buildSiblingNameSet(directChildren, caseInsensitive);
}

/**
 * Collects sibling entry names into a `Set<string>`, optionally folded to lowercase.
 * @param {ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry>} entries Directory entries.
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
 * Collects ordered, deduplicated, bounded sibling file paths from `visibleRows` matching `targetEntry`'s
 * file category (or all eligible regular files when `targetEntry` has a `"generic"` extension/MIME).
 * Excludes directories, symlinks, and Trash items, and returns `null` if `targetEntry` is absent.
 * @param {ReadonlyArray<{ entry?: import("../adapters/fs_adapter.js").ExplorerEntry }>} visibleRows Rendered pane rows in display order.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null | undefined} targetEntry Opened file entry.
 * @returns {Array<string> | null}
 */
export function collectOpenSiblingPaths(visibleRows, targetEntry) {
    if (
        !Array.isArray(visibleRows) ||
        !targetEntry ||
        targetEntry.isDir ||
        targetEntry.isSymlink ||
        (targetEntry.trashId !== null && targetEntry.trashId !== undefined) ||
        typeof targetEntry.path !== "string" ||
        targetEntry.path.length === 0
    ) {
        return null;
    }
    const targetGroup = resolveOpenSiblingGroup(targetEntry);
    const seenPaths = new Set();
    /** @type {Array<string>} */
    const siblingPaths = [];
    let currentIndex = -1;
    for (const row of visibleRows) {
        const candidate = row?.entry;
        if (
            !candidate ||
            candidate.isDir ||
            candidate.isSymlink ||
            (candidate.trashId !== null && candidate.trashId !== undefined) ||
            typeof candidate.path !== "string" ||
            candidate.path.length === 0
        ) {
            continue;
        }
        const isTarget = candidate.path === targetEntry.path;
        if (!isTarget && targetGroup !== "generic" && resolveOpenSiblingGroup(candidate) !== targetGroup) {
            continue;
        }
        if (seenPaths.has(candidate.path)) {
            continue;
        }
        seenPaths.add(candidate.path);
        if (isTarget) {
            currentIndex = siblingPaths.length;
        }
        siblingPaths.push(candidate.path);
    }
    return currentIndex >= 0 ? boundOpenSiblingPaths(siblingPaths, currentIndex) : null;
}

/**
 * Extracts, sanitizes, deduplicates, and bounds clipboard-safe paths from one or more entries.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry> | null | undefined} entryOrEntries Entry or entry list.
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
                const code =
                    error && typeof error === "object" ? /** @type {{ code?: unknown }} */ (error).code : null;
                notifyStatus(
                    code === "permission_denied"
                        ? "Copying paths requires approving clipboard:write under Settings -> Plugins."
                        : formatPluginError(error),
                    "error"
                );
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
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {ReadonlyArray<{ entry: import("../adapters/fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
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
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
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
 * Validates and deduplicates external desktop drop paths using strict absolute paths (rejecting
 * `~` shorthands) and canonical path comparison keys.
 * @param {ReadonlyArray<string>} rawPaths Raw dropped paths.
 * @returns {Array<string>}
 */
export function deduplicateValidSystemPaths(rawPaths) {
    const seen = new Set();
    const unique = [];
    for (const candidate of rawPaths) {
        if (!isStrictAbsoluteSystemPath(candidate)) {
            continue;
        }
        const compareKey = normalizePathCompareKey(candidate, "system");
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
 * Opens the `Space` Quick Preview modal rendering `renderDetailsInspector` and live Open With controls.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 */
export function openEntryPreviewModal(options) {
    /** @type {{ close: () => void } | null} */
    let modalHandle = null;
    modalHandle = options.overlays.showCustomModal({
        body: (container) => mountPreviewModalBody(options, container, () => modalHandle?.close()),
        title: options.entry.name,
        width: "lg",
    });
}

/**
 * Stats validated external drop paths in chunks of `MAX_STAT_CONCURRENCY`, checking `lifecycleSignal` between chunks.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active adapter.
 * @param {ReadonlyArray<string>} paths Deduplicated safe system paths.
 * @param {AbortSignal} lifecycleSignal Plugin lifecycle abort signal.
 * @returns {Promise<Array<import("../adapters/fs_adapter.js").ExplorerEntry> | null>}
 */
export async function statPathsInChunks(adapter, paths, lifecycleSignal) {
    const candidates = paths.map((sourcePath) => ({
        entityId: null,
        isDir: false,
        name: extractBasename(sourcePath) || sourcePath,
        path: sourcePath,
    }));
    return hydrateTransferCandidates(adapter, candidates, lifecycleSignal, {
        chunkSize: MAX_STAT_CONCURRENCY,
        rejectTrashed: false,
        returnNullOnAbort: true,
    });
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
 * @param {import("../adapters/fs_adapter.js").TransferBatchResult | null | undefined} result Adapter batch result.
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
 * Wires the Open With selector and primary open button inside the Quick Preview modal using a
 * per-render abort signal so inspector DOM reuse never attaches duplicate listeners.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {ReadonlyArray<SystemAppInfo>} apps Available Open With apps.
 * @param {AbortSignal} controlsSignal Per-render abort signal.
 * @param {() => void} closeModal Callback closing the active modal.
 * @param {(nextAppId: string | null) => void} onSelectApp Callback persisting user-selected app ID across re-renders.
 */
function bindPreviewModalControls(options, container, apps, controlsSignal, closeModal, onSelectApp) {
    const { entry, onOpenEntry } = options;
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
            onSelectApp(selectElement.value.length > 0 ? selectElement.value : null);
            syncPreviewOpenButtonLabel(openButton, apps, selectElement.value, Boolean(options.useFileHandling));
        },
        { signal: controlsSignal }
    );
    openButton?.addEventListener(
        "click",
        () => handlePreviewOpenClick(entry, selectElement, closeModal, onOpenEntry),
        { signal: controlsSignal }
    );
}

/**
 * Groups verified moved records by original `parentDir`, remapping each entry's `path` to `movedPath`.
 * @param {ReadonlyArray<{ entry: import("../adapters/fs_adapter.js").ExplorerEntry, movedPath: string, parentDir: string }>} movedRecords Verified moved records.
 * @returns {Map<string, Array<import("../adapters/fs_adapter.js").ExplorerEntry>>}
 */
function groupMovedRecordsByParent(movedRecords) {
    /** @type {Map<string, Array<import("../adapters/fs_adapter.js").ExplorerEntry>>} */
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {HTMLSelectElement | null} selectElement Optional Open With app selector.
 * @param {() => void} closeModal Callback closing the active modal.
 * @param {PreviewModalOptions["onOpenEntry"]} onOpenEntry Open handler.
 */
function handlePreviewOpenClick(entry, selectElement, closeModal, onOpenEntry) {
    if (entry.trashId !== null) {
        return;
    }
    const chosenAppId =
        selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
            ? selectElement.value
            : null;
    closeModal();
    void onOpenEntry(entry, chosenAppId);
}

/**
 * Lazily fetches Open With applications for the Quick Preview modal and re-renders when still open.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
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
 * Mounts the Quick Preview inspector body, binds Open With controls with per-render listener cleanup,
 * preserves `selectedAppId` across async preview updates, and lazily loads desktop apps/previews.
 * @param {PreviewModalOptions} options Quick Preview dependencies.
 * @param {HTMLElement} container Modal body container.
 * @param {() => void} closeModal Callback closing the active modal.
 * @returns {() => void}
 */
function mountPreviewModalBody(options, container, closeModal) {
    const { adapter, documentObject, entry, lifecycleSignal, state } = options;
    const previewAbort = new AbortController();
    /** @type {AbortController | null} */
    let controlsAbort = null;
    let currentApps =
        state.pane.openWithAppsPath === entry.path ? state.pane.openWithApps : [];
    let currentPreview =
        state.pane.inspectorPreviewPath === entry.path ? state.pane.inspectorPreview : null;
    let selectedAppId =
        state.pane.openWithAppsPath === entry.path ? state.pane.selectedOpenWithAppId : null;

    const renderBody = (apps, preview) => {
        if (previewAbort.signal.aborted) {
            return;
        }
        currentApps = apps;
        currentPreview = preview;
        controlsAbort?.abort();
        controlsAbort = new AbortController();
        renderDetailsInspector(documentObject, state.ui, container, {
            capabilities: state.capabilities,
            inQuickPreview: true,
            openWithApps: apps,
            preview,
            selectedAppId,
            selectedEntries: [entry],
            thumbnailService: state.thumbnailService ?? null,
            useFileHandling: Boolean(options.useFileHandling),
        });
        bindPreviewModalControls(
            options,
            container,
            apps,
            controlsAbort.signal,
            closeModal,
            (nextAppId) => {
                selectedAppId = nextAppId;
            }
        );
    };

    renderBody(currentApps, currentPreview);
    if (shouldFetchPreviewApps(currentApps, entry, state.capabilities)) {
        void loadPreviewOpenWithApps(adapter, entry.path, previewAbort.signal, lifecycleSignal, (loadedApps) => {
            renderBody(loadedApps, currentPreview);
        });
    }
    if (currentPreview === null && state.thumbnailService?.hasPreviews) {
        void state.thumbnailService
            .inspectEntryPreview(entry, state.capabilities.mode, { signal: previewAbort.signal })
            .then((loadedPreview) => {
                if (!previewAbort.signal.aborted && !lifecycleSignal.aborted && loadedPreview !== null) {
                    renderBody(currentApps, loadedPreview);
                }
            })
            .catch(() => {});
    }
    return () => {
        controlsAbort?.abort();
        controlsAbort = null;
        previewAbort.abort();
        disposeInspectorThumbnails(container);
    };
}

/**
 * Normalizes a single entry or entry list into a list of plain entry objects.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry> | null | undefined} entryOrEntries Entry or entry list.
 * @returns {Array<import("../adapters/fs_adapter.js").ExplorerEntry>}
 */
function normalizeCopyPathEntries(entryOrEntries) {
    if (Array.isArray(entryOrEntries)) {
        return entryOrEntries.filter((entry) => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry));
    }
    if (entryOrEntries && typeof entryOrEntries === "object") {
        return [/** @type {import("../adapters/fs_adapter.js").ExplorerEntry} */ (entryOrEntries)];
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
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Runtime explorer state.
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
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Candidate entry.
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
 * Resolves the sibling grouping category for `entry`, falling back to MIME prefix when extension is unknown.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Candidate explorer file entry.
 * @returns {string}
 */
function resolveOpenSiblingGroup(entry) {
    const category = classifyFileCategory(entry);
    if (category !== "generic") {
        return category;
    }
    const mimeType = typeof entry.mimeType === "string" ? entry.mimeType.trim().toLowerCase() : "";
    if (mimeType.startsWith("image/")) {
        return "image";
    }
    if (mimeType.startsWith("audio/")) {
        return "audio";
    }
    if (mimeType.startsWith("video/")) {
        return "video";
    }
    if (mimeType === "application/pdf") {
        return "pdf";
    }
    return "generic";
}

/**
 * Returns true when Quick Preview should lazily load desktop Open With apps for `entry`.
 * @param {ReadonlyArray<SystemAppInfo>} initialApps Cached apps already present on pane state.
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry} entry Previewed entry.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active adapter capabilities.
 * @returns {boolean}
 */
function shouldFetchPreviewApps(initialApps, entry, capabilities) {
    return initialApps.length === 0 && !entry.isDir && entry.trashId === null && capabilities.canOpenWith;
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
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   documentObject: Document,
 *   entry: import("../adapters/fs_adapter.js").ExplorerEntry,
 *   lifecycleSignal: AbortSignal,
 *   onOpenEntry: (entry: import("../adapters/fs_adapter.js").ExplorerEntry, appId: string | null) => Promise<void>,
 *   overlays: UiOverlayService,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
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
