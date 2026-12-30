// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Ambient TypeScript type contracts for Stratomicon external plugin UI modules.
 * Mirrors Stratomicon `types/frontend/*.d.ts` (`STRAT-PLUGIN 0.4.0`, Tile App Shell
 * `UI Framework`, isolated `plugin-bridge/1` external iframe sandbox, 7-namespace
 * `STRAT-UI` kit, per-vault workspace session state, and desktop System-FS host APIs).
 */

interface PlatformCapabilities {
    clipboardWriteSupported?: boolean;
    embeddedServerSupported?: boolean;
    externalOpenSupported: boolean;
    fileChooserSupported?: boolean;
    folderPickerSupported?: boolean;
    iosArchitectedUntested?: boolean;
    isDesktop?: boolean;
    isMobile?: boolean;
    nativeDialogSupported?: boolean;
    os?: string;
    platform?: string;
    revealInExplorerSupported?: boolean;
    vaultWatcherSupported?: boolean;
}

interface VaultFileEntry {
    createdAtMs?: number | null;
    documentId?: string | null;
    entityDirective?: string | null;
    entityId?: string | null;
    fileName: string;
    isHidden?: boolean;
    isNom: boolean;
    mimeType?: string;
    modifiedAtMs?: number | null;
    relativePath: string;
    sizeBytes: number;
}

interface VaultSnapshot {
    documents?: unknown[];
    entities?: unknown[];
    fileCount?: number;
    files?: VaultFileEntry[];
    folders?: string[];
    stats?: {
        blockCount: number;
        brokenLinkCount: number;
        documentCount?: number;
        entityCount?: number;
        entityCountsByDirective?: Record<string, number>;
        indexStatus?: "current" | "degraded" | "dirty" | "rebuilding";
        linkCount: number;
        templateCount?: number;
    };
    vaultName?: string;
    vaultPath: string;
}

interface ConfigScope {
    kind: string;
    name: string;
    tier?: "device" | "vault_local";
}

type ConfigValue = boolean | number | string | string[];

interface PluginDescriptor {
    active: boolean;
    approvedHostPermissions?: string[];
    codeAuditability?: string;
    configModules?: string[];
    description?: string;
    enabled: boolean;
    executionModel?: string;
    hostPermissionsDeclared?: ReadonlyArray<string>;
    id: string;
    isolationLevel?: string;
    linkHandlers?: Array<{
        priority: number;
        targets: Array<"local_path" | "url">;
        windowSlot: string;
    }>;
    missingDependencies?: string[];
    name: string;
    origin: string;
    packageFormat?: string;
    packageSha256?: string | null;
    permissions?: string[];
    required: boolean;
    requires?: string[];
    riskCategory?: string;
    riskLabel?: string;
    riskLevel: string;
    status: string;
    trustRequirement?: string;
    ui?: {
        entry: string;
        styles: string | null;
        tagName: string | null;
    } | null;
    uiSlots?: Array<{
        capabilities: string[];
        default: boolean;
        icon: string | null;
        id: string;
        minHeight: number | null;
        minWidth: number | null;
        order: number;
        placement: "bottom" | "none" | "top";
        region: string;
        tagName: string | null;
        title: string;
        windowMode: TileWindowMode;
    }>;
    version?: string;
    wasmApproved?: boolean;
    wasmArtifactAvailable?: boolean;
    wasmCommands?: string[];
    wasmDeclared?: boolean;
    wasmEnabled?: boolean;
    wasmMode?: string;
}

interface PluginConfigApi {
    get: (scope: ConfigScope, key?: string | null) => Promise<unknown>;
    removeOption: (key: string, scope?: ConfigScope | null) => Promise<unknown>;
    setOption: (key: string, value: ConfigValue, scope?: ConfigScope | null) => Promise<unknown>;
}

interface PluginFilesApi {
    copyFolder?: (sourceRelativePath: string, targetRelativePath: string) => Promise<unknown>;
    copyVaultFile?: (sourceRelativePath: string, targetRelativePath: string) => Promise<VaultFileEntry | unknown>;
    createBinaryVaultFile?: (relativePath: string, bytesBase64: string) => Promise<VaultFileEntry | unknown>;
    createRawTextFile?: (relativePath: string, content?: string) => Promise<unknown>;
    deleteFolder?: (relativePath: string, options?: boolean | { recursive?: boolean }) => Promise<unknown>;
    deleteVaultFile?: (relativePath: string, expectedRevision?: string | null) => Promise<unknown>;
    moveFolder?: (oldRelativePath: string, newRelativePath: string) => Promise<unknown>;
    moveVaultFile: (
        oldRelativePath: string,
        newRelativePath: string,
        expectedRevision?: string | null
    ) => Promise<{
        fileName: string;
        isNom: boolean;
        newRelativePath: string;
        oldRelativePath: string;
        sizeBytes: number;
    }>;
    renameFolder: (oldRelativePath: string, newName: string) => Promise<{
        folders: string[];
        movedDocumentCount?: number;
        movedEntityCount?: number;
        newRelativePath: string;
        oldRelativePath: string;
    }>;
}

interface WorkspaceStateEntry {
    data: unknown;
    updatedUtc: string | null;
    version: number;
}

interface PluginStateProvider {
    autoRestore?: boolean;
    capture: () => unknown;
    resetToDefault?: () => Promise<void> | void;
    restore: (saved: { data: unknown; version: number }) => Promise<boolean | void> | boolean | void;
    version?: number;
}

interface PluginStateApi {
    clear: (expectedVaultEpoch?: number | null) => Promise<boolean>;
    isEnabled: () => boolean;
    load: () => Promise<WorkspaceStateEntry | null>;
    markDirty: () => void;
    registerProvider: (provider: PluginStateProvider) => () => void;
    runRestore: () => Promise<boolean>;
    save: (
        data: unknown,
        options?: { expectedVaultEpoch?: number | null; immediate?: boolean; version?: number }
    ) => Promise<boolean>;
}

interface LogRecordResponse {
    recorded: boolean;
}

interface LogBatchRecordResponse {
    droppedCount: number;
    recordedCount: number;
}

interface PluginLogBatchEntry {
    event: string;
    fields?: Record<string, unknown>;
    level: string;
    message?: string | null;
}

interface PluginLogApi {
    batch: (entries: PluginLogBatchEntry[]) => Promise<LogBatchRecordResponse>;
    debug: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    error: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    event: (
        level: string,
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    info: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    warn: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    withContext: (defaultFields: Record<string, unknown>) => Readonly<PluginLogApi>;
}

interface SystemPlaceEntry {
    icon: string;
    id: string;
    kind: string;
    label: string;
    path: string;
}

interface SystemFsEntry {
    childCount: number | null;
    createdAtMs: number | null;
    extension: string;
    isDir: boolean;
    isExecutable: boolean;
    isHidden: boolean;
    isReadonly: boolean;
    isSymlink: boolean;
    mimeType: string;
    modifiedAtMs: number | null;
    name: string;
    path: string;
    permissionsText: string | null;
    sizeBytes: number;
    symlinkTarget: string | null;
}

interface SystemDirListing {
    entries: SystemFsEntry[];
    parentPath: string | null;
    path: string;
    truncated: boolean;
}

interface SystemTrashEntry {
    deletedAtMs: number | null;
    id: string;
    isDir: boolean;
    name: string;
    originalPath: string;
    sizeBytes: number;
    trashPath: string;
}

interface SystemAppInfo {
    id: string;
    isDefault: boolean;
    name: string;
}

interface SystemFsCapabilities {
    canChmod: boolean;
    canCompress: boolean;
    canOpenTerminal: boolean;
    canOpenWith: boolean;
    canRead: boolean;
    canRecents: boolean;
    canTrash: boolean;
    canWatch: boolean;
    canWrite: boolean;
    pathSeparator: "/" | "\\";
    platform: string;
}

interface SystemFsBatchOutcome {
    destinationPath: string | null;
    errorCode: string | null;
    sourcePath: string;
    status: string;
}

interface SystemFsHostApi {
    cancelJob?: (jobId: string) => Promise<boolean | void>;
    compressEntries?: (
        paths: string[],
        targetArchivePath: string,
        options?: { format?: string; jobId?: string } | null
    ) => Promise<SystemFsEntry | unknown>;
    copyEntries?: (
        sourcePaths: string[],
        targetDir: string,
        options?: { conflictPolicy?: string; jobId?: string } | null
    ) => Promise<SystemFsBatchOutcome[] | unknown>;
    createDirectory?: (parentPath: string, name: string) => Promise<SystemFsEntry | unknown>;
    createFile?: (parentPath: string, name: string) => Promise<SystemFsEntry | unknown>;
    deletePermanently?: (
        paths: string[],
        options?: { jobId?: string } | null
    ) => Promise<null | unknown>;
    emptyTrash?: () => Promise<null | unknown>;
    getCapabilities?: () => SystemFsCapabilities | Promise<SystemFsCapabilities>;
    listDirectory?: (
        path: string,
        options?: { includeHidden?: boolean } | null
    ) => Promise<SystemDirListing>;
    listOpenWithApps?: (path: string) => Promise<SystemAppInfo[]>;
    listPlaces?: () => Promise<SystemPlaceEntry[]>;
    listRecents?: (options?: { limit?: number } | null) => Promise<SystemFsEntry[]>;
    listTrash?: () => Promise<SystemTrashEntry[]>;
    moveEntries?: (
        sourcePaths: string[],
        targetDir: string,
        options?: { conflictPolicy?: string; jobId?: string } | null
    ) => Promise<SystemFsBatchOutcome[] | unknown>;
    openTerminal?: (directoryPath: string) => Promise<null | unknown>;
    openWithApp?: (path: string, appId?: string | null) => Promise<null | unknown>;
    renameEntry?: (path: string, newName: string) => Promise<SystemFsEntry | unknown>;
    restoreTrashEntries?: (ids: string[]) => Promise<null | unknown>;
    searchDirectory?: (
        rootPath: string,
        options?: {
            extensions?: string[];
            includeHidden?: boolean;
            jobId?: string;
            maxResults?: number;
            query?: string;
        } | null
    ) => Promise<SystemFsEntry[]>;
    setExecutable?: (path: string, executable: boolean) => Promise<SystemFsEntry | unknown>;
    statPath?: (path: string) => Promise<SystemFsEntry | null>;
    trashEntries?: (paths: string[]) => Promise<null | unknown>;
    unwatchDirectory?: (watchId: string) => Promise<boolean | void>;
    watchDirectory?: (path: string) => Promise<string | null>;
}

interface ScopedPluginTransport {
    call: (command: string, argumentsObject?: Record<string, unknown>) => Promise<unknown>;
    createBinaryVaultFile?: (
        relativePath: string,
        bytesBase64: string
    ) => Promise<VaultFileEntry | unknown>;
    createDocument?: (request: Record<string, unknown>) => Promise<unknown>;
    createEntity?: (request: Record<string, unknown>) => Promise<unknown>;
    createFolder?: (relativePath: string) => Promise<string[]>;
    createRawTextFile?: (relativePath: string, content?: string) => Promise<unknown>;
    deleteDocument?: (documentId: string) => Promise<unknown>;
    deleteEntity?: (entityId: string) => Promise<unknown>;
    getVaultSnapshot?: () => Promise<VaultSnapshot>;
    hasEventStream?: boolean;
    invokePluginCommand?: (
        pluginId: string,
        command: string,
        payload?: Record<string, unknown>
    ) => Promise<unknown>;
    kind: string;
    listEntities?: (filter?: Record<string, unknown>) => Promise<unknown[]>;
    listEntitiesPage?: (filter?: Record<string, unknown>) => Promise<unknown>;
    listFolders?: () => Promise<string[]>;
    listVaultFiles?: () => Promise<VaultFileEntry[]>;
    listVaultFilesPage?: (filter?: Record<string, unknown>) => Promise<unknown>;
    openFileExternally?: (relativePath: string) => Promise<null>;
    openVaultFile?: (relativePath: string, mimeType?: string | null) => Promise<unknown>;
    pluginLogBatch?: (
        pluginId: string,
        entries: PluginLogBatchEntry[]
    ) => Promise<LogBatchRecordResponse>;
    pluginLogEvent?: (
        pluginId: string,
        level: string,
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<LogRecordResponse>;
    pluginMoveVaultFile?: (
        pluginId: string,
        oldRelativePath: string,
        newRelativePath: string
    ) => Promise<unknown>;
    pluginRenameFolder?: (
        pluginId: string,
        oldRelativePath: string,
        newName: string
    ) => Promise<unknown>;
    queryVault?: (query?: Record<string, unknown>) => Promise<unknown>;
    readVaultFileBase64?: (relativePath: string) => Promise<{
        bytesBase64: string;
        fileName: string;
        mimeType: string;
        relativePath: string;
        sizeBytes: number;
    }>;
    resolvePluginAssetUrl?: (pluginId: string, assetPath: string) => string | null;
    revealFileInExplorer?: (relativePath: string) => Promise<null>;
    saveRawTextFile?: (
        relativePath: string,
        content: string,
        expectedRevision?: string | null
    ) => Promise<unknown>;
}

type ContextMenuItem =
    | {
          type: "separator";
      }
    | {
          actionId?: string;
          checked?: boolean;
          children?: ContextMenuItem[];
          danger?: boolean;
          disabled?: boolean;
          icon?: string;
          label: string;
          onSelect?: () => void;
          shortLabel?: string;
          shortcut?: string;
          type?: "item";
      };

interface ContextMenuTriggerInfo {
    altKey: boolean;
    buttons: number | null;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    source: "contextmenu" | "keyboard" | "pointer";
}

interface ShellActionContext {
    data?: Readonly<Record<string, boolean | number | string | null>>;
    kind: string;
    ownerData?: unknown;
    ownerPluginId?: string | null;
}

interface ShellActionSpec {
    category?: string;
    contexts?: ReadonlyArray<string>;
    danger?: boolean;
    description?: string;
    icon?: string;
    id: string;
    isChecked?: (actionContext?: Readonly<ShellActionContext> | null) => boolean;
    isDisabled?: (actionContext?: Readonly<ShellActionContext> | null) => boolean;
    keywords?: string[];
    menuGroup?: string;
    menuOrder?: number;
    resolveLabel?: (actionContext: Readonly<ShellActionContext>) => string;
    run: (actionContext?: Readonly<ShellActionContext> | null) => Promise<unknown> | unknown;
    shortLabel?: string;
    shortcut?: string;
    title: string;
    when?: (actionContext?: Readonly<ShellActionContext> | null) => boolean;
    whenContext?: Readonly<Record<string, boolean | number | string>>;
}

interface ShellActionSnapshot {
    category: string;
    contexts: ReadonlyArray<string>;
    danger: boolean;
    description: string;
    icon: string;
    id: string;
    keywords: ReadonlyArray<string>;
    menuGroup: string;
    menuOrder: number;
    pluginId: string | null;
    shortLabel: string;
    shortcut: string;
    title: string;
}

interface ShellActionListFilter {
    category?: string;
    context?: string;
    pluginId?: string;
}

interface ShellOpenContextMenuSpec {
    clientX: number;
    clientY: number;
    context?: ShellActionContext | ReadonlyArray<ShellActionContext> | null;
    includeGlobal?: boolean;
    items?: ReadonlyArray<ContextMenuItem> | null;
    trigger?: unknown;
}

type TileWindowMode = "multi" | "single";
type WindowDrawerSide = "bottom" | "left" | "right";
type WindowTransferEffect = "copy" | "move";

interface WindowTransferPreview {
    count?: number | null;
    icon?: string | null;
    label: string;
}

interface WindowTransferDragSpec {
    allowedEffects?: ReadonlyArray<WindowTransferEffect>;
    hints?: Record<string, unknown> | null;
    itemCount?: number;
    payload: unknown;
    preview?: WindowTransferPreview;
    samePluginMeta?: Record<string, unknown> | null;
    thresholdPx?: number;
    types: ReadonlyArray<string>;
}

interface WindowTransferOffer {
    readonly allowedEffects: ReadonlyArray<WindowTransferEffect>;
    readonly clientX: number;
    readonly clientY: number;
    readonly hints: Readonly<Record<string, unknown>> | null;
    readonly isSamePlugin: boolean;
    readonly isSameWindow: boolean;
    readonly itemCount: number;
    readonly localX: number;
    readonly localY: number;
    readonly requestedEffect: WindowTransferEffect;
    readonly samePluginMeta?: Readonly<Record<string, unknown>> | null;
    readonly sessionId: number;
    readonly sourcePluginId: string;
    readonly sourceWindowId: string;
    readonly types: ReadonlyArray<string>;
}

interface WindowTransferDropPayload extends WindowTransferOffer {
    readonly effect: WindowTransferEffect;
    readonly payload: unknown;
}

interface WindowDropEvaluation {
    accepted: boolean;
    effect?: WindowTransferEffect | "none";
    label?: string | null;
}

interface WindowDropCommitResult {
    accepted: boolean;
    effect?: WindowTransferEffect | "none";
}

interface WindowDropTargetSpec {
    accepts: ReadonlyArray<string>;
    onDragLeave?: () => void;
    onDragOver: (
        offer: Readonly<WindowTransferOffer>
    ) =>
        | Promise<boolean | WindowDropEvaluation | null | undefined>
        | boolean
        | WindowDropEvaluation
        | null
        | undefined;
    onDrop: (
        transfer: Readonly<WindowTransferDropPayload>
    ) =>
        | Promise<boolean | WindowDropCommitResult | null | undefined>
        | boolean
        | WindowDropCommitResult
        | null
        | undefined;
}

interface WindowTransferResult {
    readonly accepted: boolean;
    readonly cancelled: boolean;
    readonly effect: WindowTransferEffect | "none";
    readonly targetWindowId: string | null;
}

interface ExternalFileDropEvent {
    clientX?: number;
    clientY?: number;
    paths: string[];
    windowId?: string | null;
}

interface WindowDrawerViewSpec {
    default?: boolean;
    icon?: string;
    id: string;
    mount: (
        container: HTMLElement,
        context?: { signal: AbortSignal }
    ) => (() => void) | { dispose: () => void } | void;
    onActivate?: () => void;
    order?: number;
    title: string;
}

interface WindowMetrics {
    drawerMode: "docked" | "overlay";
    height: number;
    sizeClass: "compact" | "medium" | "wide";
    width: number;
}

interface WindowHeaderActionDescriptor {
    icon?: string;
    id: string;
    label?: string;
    onClick?: () => void;
    pressed?: boolean;
    title?: string;
}

type ClipboardEffect = "copy" | "cut";

interface ClipboardInfo {
    createdAtMs: number;
    effect: ClipboardEffect;
    hasContent: boolean;
    hints: Readonly<Record<string, unknown>>;
    id: string | null;
    itemCount: number;
    preview: Readonly<{ count: number | null; icon: string | null; label: string }>;
    revision: number;
    sourceOrigin: "internal" | "os";
    sourcePluginId: string | null;
    sourceWindowId: string | null;
    types: ReadonlyArray<string>;
}

interface ClipboardReadResult {
    dataByType: Readonly<Record<string, any>>;
    effect: ClipboardEffect;
    hints: Readonly<Record<string, unknown>>;
    id: string;
    itemCount: number;
    payload: unknown;
    preview: Readonly<{ count: number | null; icon: string | null; label: string }>;
    revision: number;
    samePluginMeta: Readonly<Record<string, unknown>> | null;
    sourceOrigin: "internal" | "os";
    sourcePluginId: string | null;
    sourceWindowId: string | null;
    text: string | null;
    types: ReadonlyArray<string>;
}

type ClipboardPayload = ClipboardReadResult;

interface ClipboardPasteResult {
    accepted: boolean;
    consumeCut: boolean;
    effect: "copy" | "cut" | "none";
    message: string | null;
}

interface ClipboardPasteMenuItem {
    actionId: string;
    icon: string | null;
    label: string;
    priority: number;
    run: () => Promise<Readonly<ClipboardPasteResult>>;
}

interface ClipboardWriteSpec {
    dataByType?: Record<string, unknown>;
    effect?: ClipboardEffect;
    hints?: Record<string, unknown> | null;
    osText?: string | null;
    payload?: unknown;
    preview?: { count?: number | null; icon?: string | null; label?: string } | null;
    samePluginMeta?: Record<string, unknown> | null;
    syncToOs?: boolean;
    text?: string | null;
    types?: ReadonlyArray<string>;
}

interface ClipboardActionSpec {
    accepts: ReadonlyArray<string>;
    icon?: string | null;
    id: string;
    label: string;
    priority?: number;
    run: (
        payload: Readonly<ClipboardReadResult>,
        surfaceContext: Record<string, any>
    ) =>
        | Promise<boolean | Partial<ClipboardPasteResult> | null | undefined>
        | boolean
        | Partial<ClipboardPasteResult>
        | null
        | undefined;
    surfaces?: ReadonlyArray<string>;
    whenHints?: Record<string, unknown> | null;
}

interface ClipboardTargetSpec {
    accepts?: ReadonlyArray<string>;
    onCopy?: () =>
        | Promise<ClipboardWriteSpec | boolean | null | undefined>
        | ClipboardWriteSpec
        | boolean
        | null
        | undefined;
    onCut?: () =>
        | Promise<ClipboardWriteSpec | boolean | null | undefined>
        | ClipboardWriteSpec
        | boolean
        | null
        | undefined;
    onPaste?: (
        payload: Readonly<ClipboardReadResult>,
        surfaceContext: Record<string, any>
    ) =>
        | Promise<boolean | Partial<ClipboardPasteResult> | null | undefined>
        | boolean
        | Partial<ClipboardPasteResult>
        | null
        | undefined;
    onProbe?: (
        info: Readonly<ClipboardInfo>,
        surfaceContext: Record<string, any>
    ) => Promise<boolean> | boolean;
    priority?: number;
}

interface ShellClipboardApi {
    clear: () => Promise<boolean> | boolean;
    consumeCut: (expectedItemId?: string | null) => Promise<boolean> | boolean;
    executeAction?: (
        actionId: string,
        surfaceContext?: Record<string, any>
    ) => Promise<Readonly<ClipboardPasteResult>>;
    getInfo: () => Readonly<ClipboardInfo>;
    paste: (surfaceContext?: Record<string, any>) => Promise<Readonly<ClipboardPasteResult>>;
    read: () => Promise<Readonly<ClipboardReadResult> | null>;
    registerAction: (spec: ClipboardActionSpec) => () => void;
    resolvePasteMenu: (
        surfaceContext?: Record<string, any>
    ) => Promise<ReadonlyArray<Readonly<ClipboardPasteMenuItem>>>;
    resolvePasteMenuSync?: (
        surfaceContext?: Record<string, any>
    ) => ReadonlyArray<Readonly<ClipboardPasteMenuItem>>;
    syncFromOs: () => Promise<Readonly<ClipboardInfo>>;
    write: (spec: ClipboardWriteSpec) => Promise<Readonly<ClipboardInfo> | null>;
}

interface WindowShellApi {
    activateDrawerView: (side: WindowDrawerSide, viewId: string) => void;
    close: () => Promise<boolean> | void;
    focus: () => Promise<boolean> | void;
    getMetrics: () => WindowMetrics;
    onBeforeClose: (guard: () => Promise<boolean> | boolean) => () => void;
    onCaptureCloseState: (handler: () => unknown) => () => void;
    onExternalFileDrop: (handler: (event: ExternalFileDropEvent) => void) => () => void;
    registerClipboardTarget?: (spec: ClipboardTargetSpec) => () => void;
    registerDrawerView: (side: WindowDrawerSide, spec: WindowDrawerViewSpec) => () => void;
    registerDropTarget?: (spec: WindowDropTargetSpec) => () => void;
    setDirty: (dirty: boolean) => Promise<unknown> | void;
    setDrawerOpen: (side: WindowDrawerSide, open: boolean) => void;
    setHeaderActions: (
        actions: Array<HTMLElement | WindowHeaderActionDescriptor>
    ) => Promise<unknown> | void;
    setHeaderBadge: (
        text: string | null,
        tone?: "error" | "info" | "success" | "warn"
    ) => Promise<unknown> | void;
    setIcon: (iconName: string) => Promise<unknown> | void;
    setSubtitle: (subtitle: string | null) => Promise<unknown> | void;
    setTitle: (nextTitle: string) => Promise<unknown> | void;
    startDrag?: (
        pointerEvent: PointerEvent | Record<string, any>,
        spec: WindowTransferDragSpec
    ) => Promise<Readonly<WindowTransferResult>>;
}

interface WindowMountContext {
    container: HTMLElement;
    launchParams?: Record<string, unknown> | null;
    restoredState?: unknown;
    readonly signal?: AbortSignal;
    windowId: string;
    windowShell: Readonly<WindowShellApi>;
    workspaceId: number;
}

type ShellCommandSpec = ShellActionSpec;

interface ShellOpenLinkPayload {
    kind: "local_path" | "url";
    label: string | null;
    newWindow: boolean;
    target: string;
    windowId: string;
}

interface ShellOpenWindowInfo {
    dirty: boolean;
    icon: string;
    pluginId: string;
    title: string;
    typeId: string;
    windowId: string;
    workspaceId: number;
}

interface ShellDialogSpec {
    body?: string | ((container: HTMLElement) => (() => void) | void);
    cancelLabel?: string;
    confirmDanger?: boolean;
    confirmLabel?: string;
    title: string;
    width?: "sm" | "md" | "lg";
}

interface ShellPromptSpec {
    confirmLabel?: string;
    defaultValue?: string;
    label?: string;
    placeholder?: string;
    selectStem?: boolean;
    title: string;
    validate?: (value: string) => string | null;
}

interface ShellPopoverSpec {
    align?: "start" | "end";
    anchor: HTMLElement;
    ariaLabel?: string;
    mount: (container: HTMLElement, close: () => void) => (() => void) | void;
    onClose?: () => void;
    placement?: "top" | "bottom";
}

interface ShellActiveEntityInfo {
    entityId: string;
    relativePath: string | null;
    title: string | null;
    windowId: string;
}

interface ShellPluginApi {
    clipboard?: Readonly<ShellClipboardApi>;
    closeSettings?: () => Promise<boolean> | void;
    closeWindow?: (windowId: string) => Promise<boolean>;
    copyText?: (text: string) => Promise<boolean>;
    createIcon?: (iconName: string, extraClass?: string) => Element;
    emit: (eventName: string, payload?: unknown) => Promise<unknown> | void;
    focusWindow?: (windowId: string) => Promise<boolean> | boolean;
    getActiveEntity?: () => Readonly<ShellActiveEntityInfo> | null;
    getFocusedWindowId?: () => Promise<string | null> | string | null;
    getOpenWindows?: () =>
        | Promise<ReadonlyArray<Readonly<ShellOpenWindowInfo>>>
        | ReadonlyArray<Readonly<ShellOpenWindowInfo>>;
    getPlatformCapabilities?: () => Promise<PlatformCapabilities | null> | PlatformCapabilities | null;
    getTheme: () => string;
    getVaultEpoch?: () => number;
    getVaultSnapshot?: () => Promise<VaultSnapshot | null> | VaultSnapshot | null;
    isContextMenuOpen?: () => boolean;
    isModalOpen?: () => boolean;
    isNodeInContextMenu?: (node: Node | null | undefined) => boolean;
    listActions?: (filter?: ShellActionListFilter) => ReadonlyArray<Readonly<ShellActionSnapshot>>;
    notify?: (message: string, tone?: string, undoHandler?: (() => void) | null) => Promise<boolean> | void;
    on: (eventName: string, handler: (payload?: unknown) => void) => () => void;
    openContextMenu?: (spec: ShellOpenContextMenuSpec) => Promise<boolean> | void;
    openEntity?: (
        entityId: string,
        blockId?: string | null,
        openOptions?: { newWindow?: boolean; placement?: string }
    ) => Promise<boolean> | boolean;
    openExternalLink?: (
        kind: "local_path" | "url",
        target: string,
        openOptions?: { label?: string | null; newWindow?: boolean; placement?: string; targetWindowId?: string }
    ) => Promise<boolean>;
    openSettings?: (tabId?: string) => Promise<boolean> | void;
    openSystemFile?: (
        absolutePath: string,
        openOptions?: {
            mimeType?: string | null;
            newWindow?: boolean;
            placement?: string;
            siblings?: string[] | null;
            targetWindowId?: string;
        }
    ) => Promise<boolean> | boolean;
    openVaultFile?: (
        relativePath: string,
        openOptions?: {
            mimeType?: string | null;
            newWindow?: boolean;
            placement?: string;
            siblings?: string[] | null;
            targetWindowId?: string;
        }
    ) => Promise<boolean> | boolean;
    registerAction?: (spec: ShellActionSpec) => () => void;
    registerCommand?: (spec: ShellCommandSpec) => () => void;
    registerRibbonAction?: (spec: {
        icon?: string;
        id: string;
        isActive?: () => boolean;
        onClick: () => void;
        order?: number;
        placement?: "bottom" | "top";
        title?: string;
        tooltip?: string;
    }) => () => void;
    registerSettingsSection: (spec: {
        description?: string;
        icon?: string;
        id: string;
        mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
        onActivate?: () => void;
        order?: number;
        title?: string;
    }) => () => void;
    registerTopBarStatusItem?: (spec: {
        id: string;
        mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
        order?: number;
    }) => () => void;
    registerWindowType: (spec: {
        canRestore?: () => boolean;
        capabilities?: string[];
        default?: boolean;
        description?: string;
        findWindowForVaultFile?: (relativePath: string) => string | null;
        icon?: string;
        id: string;
        minHeight?: number;
        minWidth?: number;
        mobileLabel?: string;
        mount: (
            context: Readonly<WindowMountContext>
        ) => (() => void) | { dispose: () => void } | void;
        onOpenEntity?: (payload: {
            blockId: string | null;
            entityId: string;
            newWindow: boolean;
            windowId: string;
        }) => void;
        onOpenLink?: (payload: {
            kind: "local_path" | "url";
            label: string | null;
            newWindow: boolean;
            target: string;
            windowId: string;
        }) => void;
        onOpenSystemFile?: (payload: {
            newWindow: boolean;
            systemFile: Readonly<Record<string, unknown>>;
            windowId: string;
        }) => void;
        onOpenVaultFile?: (payload: {
            newWindow: boolean;
            opened?: Record<string, unknown> | null;
            relativePath: string;
            siblings?: string[] | null;
            windowId: string;
        }) => void;
        order?: number;
        placement?: "bottom" | "none" | "top";
        ribbonVisible?: boolean | (() => boolean);
        title?: string;
        windowMode?: TileWindowMode;
    }) => () => void;
    setWindowActiveEntity?: (
        windowId: string,
        entityInfo: { entityId: string; relativePath?: string | null; title?: string | null } | null
    ) => Promise<boolean> | boolean;
    showConfirm?: (spec: ShellDialogSpec) => Promise<boolean>;
    showContextMenu?: (clientX: number, clientY: number, items: ContextMenuItem[]) => void;
    showDialog?: (spec: ShellDialogSpec) => { close: () => void };
    showPopover?: (spec: ShellPopoverSpec) => { close: () => void };
    showPrompt?: (spec: ShellPromptSpec) => Promise<string | null>;
    spawnWindow?: (
        typeId: string,
        spawnOptions?: Record<string, unknown>
    ) => Promise<string | null> | string | null;
}

/** Discrete thumbnail size bucket (`sm`=64px, `md`=256px, `lg`=512px, `xl`=1024px). */
type ThumbnailSizeBucket = "lg" | "md" | "sm" | "xl";

/** Target descriptor accepted by `context.thumbnails` and `context.previews`. */
type ThumbnailTarget =
    | { kind: "system"; path: string }
    | { kind: "vault"; relativePath: string };

/** Options accepted by `context.thumbnails.request`. */
interface ThumbnailRequestOptions {
    cacheBustToken?: string | number | null;
    preserveAnimation?: boolean;
    signal?: AbortSignal | null;
    size?: ThumbnailSizeBucket;
    target: ThumbnailTarget;
}

/** Ready or unsupported client result returned by `context.thumbnails.request`. */
type ThumbnailClientResult =
    | {
          animated: boolean;
          cacheHit: boolean;
          contentType: string;
          etag: string;
          height: number;
          providerId: string;
          release: () => void;
          sourceHeight: number | null;
          sourceWidth: number | null;
          status: "ready";
          url: string;
          width: number;
      }
    | {
          animated: boolean;
          mimeType: string;
          status: "unsupported";
      };

/** Options accepted by `context.thumbnails.bindImage`. */
interface ThumbnailBindImageOptions {
    cacheBustToken?: string | number | null;
    lazy?: boolean;
    onError?: (error: unknown) => void;
    onLoaded?: (meta: {
        animated: boolean;
        cacheHit: boolean;
        contentType: string;
        etag: string;
        height: number;
        providerId: string;
        sourceHeight: number | null;
        sourceWidth: number | null;
        url: string;
        width: number;
    }) => void;
    onUnsupported?: (info: { animated: boolean; mimeType: string }) => void;
    preserveAnimation?: boolean;
    signal?: AbortSignal | null;
    size?: ThumbnailSizeBucket;
    target: ThumbnailTarget;
}

/** Lifecycle controller returned by `context.thumbnails.bindImage`. */
interface ThumbnailImageBinding {
    dispose: () => void;
    reload: (nextOptions?: Partial<ThumbnailBindImageOptions>) => void;
    restoreIfTrimmed: () => void;
    trimMemory: () => void;
}

/** Central capability-scoped thumbnail API exposed at `context.thumbnails`. */
interface PluginThumbnailsApi {
    bindImage: (
        imageElement: HTMLImageElement,
        options: ThumbnailBindImageOptions
    ) => ThumbnailImageBinding;
    request: (options: ThumbnailRequestOptions) => Promise<ThumbnailClientResult>;
    trimMemory: () => void;
}

/** Semantic category of a Tier B structured `FilePreview`. */
type FilePreviewKind =
    | "archive"
    | "audio"
    | "binary"
    | "document"
    | "folder"
    | "image"
    | "pdf"
    | "text"
    | "video";

/** One metadata chip attached to a Tier B `FilePreview`. */
interface PreviewMetadataItem {
    key: string;
    label: string;
    value: string;
}

/** Structured pure-data Tier B preview returned by `context.previews.inspect`. */
interface FilePreview {
    animated: boolean;
    coverRelativePath: string | null;
    excerptLines: string[];
    fileName: string;
    height: number | null;
    kind: FilePreviewKind;
    metadata: PreviewMetadataItem[];
    mimeType: string;
    sizeBytes: number;
    thumbnailSupported: boolean;
    title: string;
    width: number | null;
}

/** Central capability-scoped Tier B structured preview API exposed at `context.previews`. */
interface PluginPreviewsApi {
    inspect: (request: { target: ThumbnailTarget } | ThumbnailTarget) => Promise<FilePreview>;
}

interface ShellPluginContext {
    bridge?: Readonly<{
        on: (topic: string, handler: (payload?: any) => void) => () => void;
        protocol: string;
        request: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    }>;
    config: Readonly<PluginConfigApi>;
    documentObject: Document;
    files?: Readonly<PluginFilesApi>;
    globalObject?: Record<string, unknown>;
    log: Readonly<PluginLogApi>;
    plugin: Readonly<PluginDescriptor>;
    pluginId?: string;
    previews?: Readonly<PluginPreviewsApi>;
    shell: Readonly<ShellPluginApi>;
    readonly signal?: AbortSignal;
    state?: Readonly<PluginStateApi>;
    systemFs?: Readonly<SystemFsHostApi>;
    thumbnails?: Readonly<PluginThumbnailsApi>;
    transport: Readonly<ScopedPluginTransport>;
    ui: Readonly<StratomiconUiApi>;
}

type UiChildInput =
    | Node
    | string
    | false
    | null
    | undefined
    | ReadonlyArray<UiChildInput>
    | Iterable<UiChildInput>;

interface UiElementOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    children?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    hidden?: boolean;
    placeholder?: string;
    textContent?: string;
    title?: string;
    type?: string;
    value?: string;
}

interface UiSvgIconOptions {
    className?: string | ReadonlyArray<string | false | null | undefined> | null;
    fill?: string;
    size?: "md" | "sm" | "xs";
    strokeWidth?: string;
    viewBox?: string;
}

interface UiBoundingRect {
    bottom: number;
    height: number;
    left: number;
    right: number;
    top: number;
    width: number;
}

interface UiThemeTokenMap {
    readonly accent: string;
    readonly accentSoft: string;
    readonly bg: string;
    readonly border: string;
    readonly borderSubtle: string;
    readonly chromeBg: string;
    readonly danger: string;
    readonly dangerSoft: string;
    readonly fontMono: string;
    readonly fontSans: string;
    readonly onAccent: string;
    readonly onDanger: string;
    readonly radius: string;
    readonly radiusSm: string;
    readonly selectChevron: string;
    readonly shadowPopover: string;
    readonly success: string;
    readonly successSoft: string;
    readonly surface: string;
    readonly surfaceAlt: string;
    readonly surfaceHover: string;
    readonly template: string;
    readonly templateSoft: string;
    readonly text: string;
    readonly textMuted: string;
    readonly warn: string;
    readonly warnSoft: string;
    readonly workspaceBg: string;
}

type UiThemeTokenValues = Record<keyof UiThemeTokenMap, string>;

interface UiThemeSnapshot {
    readonly theme: "dark" | "light";
    readonly tokens: Readonly<UiThemeTokenValues>;
}

interface UiZIndexTiers {
    readonly extensionOverlay: number;
    readonly hostModal: number;
    readonly local: number;
    readonly priorityTop: number;
    readonly workspace: number;
}

interface UiStyleScope {
    className: (...parts: Array<string | null | undefined>) => string;
    extend: <T extends Element>(element: T, ...parts: Array<string | null | undefined>) => T;
    readonly prefix: string;
    varName: (suffix: string) => string;
}

interface UiBadgeOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    label: string;
    mono?: boolean;
    tabular?: boolean;
    title?: string;
    tone?: "accent" | "danger" | "neutral" | "success" | "template" | "warn";
}

interface UiBannerOptions {
    actions?: UiChildInput;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    children?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    message?: string;
    title?: string;
    tone?: "danger" | "info" | "success" | "warn";
}

interface UiButtonOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    icon?: Node | null;
    label?: string;
    onClick?: (event: MouseEvent) => void;
    pressed?: boolean;
    signal?: AbortSignal;
    size?: "md" | "xs";
    title?: string;
    variant?:
        | "danger"
        | "danger-solid"
        | "default"
        | "ghost"
        | "ghost-danger"
        | "primary"
        | "solid";
}

interface UiCardOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    children?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    footer?: UiChildInput;
    header?: UiChildInput;
    interactive?: boolean;
    padding?: "md" | "none" | "sm";
    selected?: boolean;
}

interface UiEmptyStateOptions {
    actions?: UiChildInput;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    description?: string;
    icon?: Node | null;
    title: string;
}

interface UiFieldOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    control: HTMLElement | null;
    error?: string | null;
    hint?: string;
    id?: string;
    label: string;
}

interface UiFieldHandle {
    errorNode: HTMLElement;
    labelNode: HTMLElement;
    root: HTMLElement;
    setError: (message: string | null) => void;
}

interface UiFramedCardOptions {
    actions?: UiChildInput;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    body?: UiChildInput;
    chip?: string;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    embeddedInBlockCard?: boolean;
    footer?: UiChildInput;
}

interface UiFramedCardHandle {
    actionsNode: HTMLElement;
    bodyNode: HTMLElement;
    chipNode: HTMLElement;
    footerNode: HTMLElement;
    headerNode: HTMLElement;
    root: HTMLElement;
    setChip: (label: string) => void;
    setFooter: (content: UiChildInput) => void;
}

interface UiIconButtonOptions {
    activeTab?: boolean;
    ariaLabel: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    icon?: Node | null;
    onClick?: (event: MouseEvent) => void;
    pressed?: boolean;
    signal?: AbortSignal;
    size?: "md" | "sm";
    title?: string;
}

interface UiInputOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    invalid?: boolean;
    mono?: boolean;
    onChange?: (value: string, event: Event) => void;
    onInput?: (value: string, event: Event) => void;
    placeholder?: string;
    readOnly?: boolean;
    signal?: AbortSignal;
    title?: string;
    type?: "email" | "number" | "password" | "search" | "text" | "url";
    value?: string;
}

interface UiListRowOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    cursor?: boolean;
    disabled?: boolean;
    leading?: UiChildInput;
    onClick?: (event: MouseEvent) => void;
    selected?: boolean;
    signal?: AbortSignal;
    subtitle?: string;
    title: string;
    titleTooltip?: string;
    trailing?: UiChildInput;
}

interface UiProgressBarOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    label?: string;
    max?: number;
    tone?: "accent" | "danger" | "success" | "warn";
    value?: number | null;
}

interface UiProgressBarHandle {
    root: HTMLElement;
    setLabel: (label: string | null | undefined) => void;
    setTone: (tone: "accent" | "danger" | "success" | "warn") => void;
    setValue: (value: number | null | undefined, max?: number) => void;
}

interface UiSectionOptions {
    actions?: UiChildInput;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    children?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    description?: string;
    title?: string;
}

interface UiSectionHandle {
    bodyNode: HTMLElement;
    headerNode: HTMLElement;
    root: HTMLElement;
}

interface UiSelectOption {
    disabled?: boolean;
    label: string;
    value: string;
}

interface UiSelectOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    invalid?: boolean;
    onChange?: (value: string, event: Event) => void;
    options: ReadonlyArray<UiSelectOption>;
    signal?: AbortSignal;
    title?: string;
    value?: string;
}

interface UiSurfaceOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    children?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    plane?: "chrome" | "contained" | "surface" | "workspace";
}

interface UiTabItem {
    badge?: string;
    disabled?: boolean;
    icon?: Node | null;
    id: string;
    label: string;
}

interface UiTabsOptions {
    activeId?: string;
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    onChange?: (id: string) => void;
    signal?: AbortSignal;
    tabs: ReadonlyArray<UiTabItem>;
    variant?: "segmented" | "tabs";
}

interface UiTabsHandle {
    dispose: () => void;
    getActiveId: () => string | null;
    root: HTMLElement;
    setActiveId: (id: string) => void;
}

interface UiTextareaOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    disabled?: boolean;
    invalid?: boolean;
    ltrCode?: boolean;
    mono?: boolean;
    onInput?: (value: string, event: Event) => void;
    placeholder?: string;
    readOnly?: boolean;
    rows?: number;
    signal?: AbortSignal;
    title?: string;
    value?: string;
}

interface UiToggleOptions {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    checked?: boolean;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    description?: string;
    disabled?: boolean;
    label?: string;
    onChange?: (checked: boolean, event: MouseEvent) => void;
    signal?: AbortSignal;
}

interface UiToggleHandle {
    button: HTMLButtonElement;
    isChecked: () => boolean;
    root: HTMLElement;
    setChecked: (checked: boolean) => void;
    setDisabled: (disabled: boolean) => void;
}

interface UiToolbarOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    center?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    left?: UiChildInput;
    right?: UiChildInput;
}

interface UiVirtualListOptions<T = unknown> {
    ariaLabel?: string;
    attrs?: Readonly<Record<string, string | null | undefined>>;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    emptyState?: Node | string | null;
    itemHeight: number;
    items?: ReadonlyArray<T>;
    overscan?: number;
    renderItem: (item: T, index: number) => HTMLElement;
    signal?: AbortSignal;
}

interface UiVirtualListHandle<T = unknown> {
    dispose: () => void;
    getVisibleRange: () => { endIndex: number; startIndex: number };
    refresh: () => void;
    root: HTMLElement;
    scrollToIndex: (index: number, align?: "auto" | "center" | "end" | "start") => void;
    setItems: (nextItems: ReadonlyArray<T>) => void;
}

interface UiSelectionRect {
    bottom: number;
    height: number;
    left: number;
    right: number;
    top: number;
    width: number;
}

interface UiSelectionState {
    anchorId: string | null;
    cursorId: string | null;
    selectedIds: Set<string>;
}

interface UiPointerDragSnapshot {
    items: ReadonlyArray<string>;
    mode: "copy" | "move";
    sourceZone: string | null;
}

interface UiResolvedDropTarget {
    element: Element | null;
    label?: string;
    scrollContainer?: HTMLElement | null;
    target: any;
}

interface UiPointerDropPayload {
    items: ReadonlyArray<string>;
    mode: "copy" | "move";
    sourceZone: string | null;
    target: any;
}

interface UiPointerDragOptions {
    documentObject: Document;
    enableCopyMode?: boolean;
    globalObject?: Record<string, any>;
    modeLabels?: { copy?: string; move?: string };
    now?: () => number;
    onDragStateChange?: (active: boolean) => void;
    onDrop: (payload: UiPointerDropPayload) => void;
    resolveDropTarget: (
        clientX: number,
        clientY: number,
        dragSnapshot: UiPointerDragSnapshot
    ) => UiResolvedDropTarget | null;
    showModeBadge?: boolean;
}

interface UiPointerDragController {
    beginDrag: (
        event: PointerEvent,
        options: {
            items: ReadonlyArray<string>;
            label?: string;
            sourceElement?: HTMLElement | null;
            sourceZone?: string | null;
        }
    ) => void;
    cancel: () => void;
    dispose: () => void;
    isDragging: () => boolean;
    shouldSuppressClick: () => boolean;
}

interface UiOverlayChoiceOption {
    defaultFocus?: boolean;
    disabled?: boolean;
    id: string;
    label: string;
    variant?: "danger" | "default" | "primary";
}

interface UiOverlayChoiceSpec {
    applyToAllLabel?: string;
    choices: ReadonlyArray<UiOverlayChoiceOption>;
    lead?: string;
    message?: string;
    title: string;
    width?: "lg" | "md" | "sm";
}

interface UiOverlayShortcutItem {
    description: string;
    keys: ReadonlyArray<string>;
    note?: string;
}

interface UiOverlayShortcutSection {
    items: ReadonlyArray<UiOverlayShortcutItem>;
    title: string;
}

interface UiOverlayServiceOptions {
    documentObject: Document;
    globalObject?: Record<string, any>;
    shell?: Partial<ShellPluginApi> | null;
}

interface UiOverlayService {
    choose: (
        spec: UiOverlayChoiceSpec
    ) => Promise<{ actionId: string; applyToAll: boolean } | null>;
    closeAll: () => void;
    closePopover: () => void;
    confirm: (spec: ShellDialogSpec) => Promise<boolean>;
    dispose: () => void;
    isModalOpen: () => boolean;
    isPopoverOpen: () => boolean;
    prompt: (spec: ShellPromptSpec) => Promise<string | null>;
    showCustomModal: (spec: ShellDialogSpec) => { close: () => void };
    showPopover: (spec: ShellPopoverSpec) => { close: () => void };
    showShortcutsModal: (
        title: string,
        sections: ReadonlyArray<UiOverlayShortcutSection>
    ) => { close: () => void };
}

interface UiShortcutBinding {
    action: (event: KeyboardEvent) => void;
    allowInInput?: boolean;
    combo: string;
    description?: string;
    note?: string;
    section?: string;
    when?: (event: KeyboardEvent) => boolean;
}

interface UiShortcutManagerOptions {
    bindings: ReadonlyArray<UiShortcutBinding>;
    isActive?: () => boolean;
    isSuspended?: () => boolean;
}

interface UiShortcutManager {
    attach: (documentObject: Document, signal?: AbortSignal | null) => void;
    getSections: () => UiOverlayShortcutSection[];
    handleKeyDown: (event: KeyboardEvent) => boolean;
}

interface UiWorkspaceLocationInput {
    data?: Record<string, unknown> | null;
    icon?: string | null;
    key: string;
    kind?: string;
    title?: string;
    tooltip?: string;
}

interface UiWorkspaceLocation {
    data: Record<string, unknown> | null;
    icon: string | null;
    key: string;
    kind: string;
    title: string;
    tooltip: string;
}

interface UiWindowNavigationOptions {
    cloneLocationData?: (data: Record<string, unknown>) => Record<string, unknown>;
    cloneViewState?: (
        state: Record<string, unknown>,
        location: UiWorkspaceLocation
    ) => Record<string, unknown>;
    createViewState?: (location: UiWorkspaceLocation) => Record<string, unknown>;
    defaultTitle?: string;
    isSameLocation?: (first: UiWorkspaceLocation, second: UiWorkspaceLocation) => boolean;
    maxHistoryEntries?: number;
    onNavigate?: (
        navigation: UiWindowNavigationState,
        location: UiWorkspaceLocation,
        reason: "back" | "forward" | "navigate" | "reset"
    ) => void;
}

interface UiSerializedWindowNavigation {
    history: UiWorkspaceLocation[];
    historyIndex: number;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
    version: 1;
}

interface UiWindowNavigationState {
    defaultLocation: UiWorkspaceLocation;
    history: UiWorkspaceLocation[];
    historyIndex: number;
    historyStates: Array<unknown>;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
}

interface StratomiconUiComponentsApi {
    createBadge: (documentObject: Document, options: UiBadgeOptions) => HTMLElement;
    createBanner: (documentObject: Document, options: UiBannerOptions) => HTMLElement;
    createButton: (documentObject: Document, options: UiButtonOptions) => HTMLButtonElement;
    createCard: (documentObject: Document, options?: UiCardOptions) => HTMLElement;
    createEmptyState: (documentObject: Document, options: UiEmptyStateOptions) => HTMLElement;
    createField: (documentObject: Document, options: UiFieldOptions) => UiFieldHandle;
    createFramedCard: (
        documentObject: Document,
        options?: UiFramedCardOptions
    ) => UiFramedCardHandle;
    createIconButton: (documentObject: Document, options: UiIconButtonOptions) => HTMLButtonElement;
    createInput: (documentObject: Document, options?: UiInputOptions) => HTMLInputElement;
    createListRow: (documentObject: Document, options: UiListRowOptions) => HTMLElement;
    createProgressBar: (documentObject: Document, options?: UiProgressBarOptions) => UiProgressBarHandle;
    createSection: (documentObject: Document, options: UiSectionOptions) => UiSectionHandle;
    createSelect: (documentObject: Document, options: UiSelectOptions) => HTMLSelectElement;
    createSurface: (documentObject: Document, options?: UiSurfaceOptions) => HTMLElement;
    createTabs: (documentObject: Document, options: UiTabsOptions) => UiTabsHandle;
    createTextarea: (documentObject: Document, options?: UiTextareaOptions) => HTMLTextAreaElement;
    createToggle: (documentObject: Document, options: UiToggleOptions) => UiToggleHandle;
    createToolbar: (documentObject: Document, options?: UiToolbarOptions) => HTMLElement;
    createVirtualList: <T = unknown>(
        documentObject: Document,
        options: UiVirtualListOptions<T>
    ) => UiVirtualListHandle<T>;
}

interface StratomiconUiDomApi {
    readonly SVG_NAMESPACE: string;
    appendChildren: (documentObject: Document, parent: ParentNode, children: UiChildInput) => void;
    clampNumber: (value: number, minimum: number, maximum: number) => number;
    composeClasses: (
        ...inputs: Array<string | ReadonlyArray<string | false | null | undefined> | false | null | undefined>
    ) => string;
    createElement: (
        documentObject: Document,
        tagName: string,
        options?: UiElementOptions | null
    ) => HTMLElement;
    createKbdBadge: (documentObject: Document, keyLabel: string) => HTMLElement;
    createSvgIcon: (
        documentObject: Document,
        shapes: ReadonlyArray<readonly [string, Readonly<Record<string, string>> | null | undefined]>,
        options?: UiSvgIconOptions | null
    ) => Element;
    isEditableTarget: (target: unknown) => boolean;
    readBoundingRect: (element: Element | null | undefined) => UiBoundingRect | null;
    replaceChildrenSafe: (
        documentObject: Document,
        parent: ParentNode,
        children: UiChildInput
    ) => void;
}

interface StratomiconUiOverlaysApi {
    createOverlayService: (options: UiOverlayServiceOptions) => UiOverlayService;
}

interface StratomiconUiPointerDragApi {
    createPointerDragController: (options: UiPointerDragOptions) => UiPointerDragController;
}

interface StratomiconUiSelectionApi {
    clearSelection: (state: UiSelectionState, options?: { keepCursor?: boolean }) => void;
    computeNormalizedRect: (
        startX: number,
        startY: number,
        currentX: number,
        currentY: number
    ) => UiSelectionRect;
    createSelectionState: () => UiSelectionState;
    getSelectedIds: (
        state: UiSelectionState,
        visibleIds?: ReadonlyArray<string> | null
    ) => string[];
    moveCursor: (
        state: UiSelectionState,
        visibleIds: ReadonlyArray<string>,
        delta: number,
        options?: { extend?: boolean; preserveSelection?: boolean }
    ) => string | null;
    reconcileSelection: (state: UiSelectionState, visibleIds: ReadonlyArray<string>) => void;
    selectAll: (state: UiSelectionState, visibleIds: ReadonlyArray<string>) => void;
    selectByMarqueeRect: (
        state: UiSelectionState,
        itemRects: ReadonlyArray<{
            id: string;
            rect: { bottom: number; left: number; right: number; top: number };
        }>,
        marqueeRect: { bottom: number; left: number; right: number; top: number },
        options?: boolean | { additive?: boolean; baseSelectedIds?: Iterable<string> | null }
    ) => void;
    selectRange: (
        state: UiSelectionState,
        visibleIds: ReadonlyArray<string>,
        targetId: string,
        additive: boolean
    ) => void;
    selectSingle: (state: UiSelectionState, id: string) => void;
    toggleItem: (state: UiSelectionState, id: string) => void;
}

interface StratomiconUiShortcutsApi {
    buildShortcutSections: (
        bindings: ReadonlyArray<UiShortcutBinding>
    ) => UiOverlayShortcutSection[];
    createShortcutManager: (options: UiShortcutManagerOptions) => UiShortcutManager;
    formatShortcutKey: (keyName: string) => string;
}

interface StratomiconUiThemeApi {
    readonly UI_TOKENS: Readonly<UiThemeTokenMap>;
    readonly UI_Z_INDEX: Readonly<UiZIndexTiers>;
    createStyleScope: (prefix: string) => Readonly<UiStyleScope>;
    getActiveTheme: (documentObject: Document | null | undefined) => "dark" | "light";
    readThemeSnapshot: (
        documentObject: Document | null | undefined,
        globalObject?: Record<string, any>
    ) => Readonly<UiThemeSnapshot>;
    readToken: (
        documentObject: Document | null | undefined,
        tokenKeyOrVar: string,
        globalObject?: Record<string, any>
    ) => string;
    tokenVar: (tokenKeyOrVar: string) => string;
}

interface StratomiconUiApi {
    readonly components: Readonly<StratomiconUiComponentsApi>;
    readonly dom: Readonly<StratomiconUiDomApi>;
    readonly overlays: Readonly<StratomiconUiOverlaysApi>;
    readonly pointerDrag: Readonly<StratomiconUiPointerDragApi>;
    readonly selection: Readonly<StratomiconUiSelectionApi>;
    readonly shortcuts: Readonly<StratomiconUiShortcutsApi>;
    readonly theme: Readonly<StratomiconUiThemeApi>;
    readonly version: string;
}
