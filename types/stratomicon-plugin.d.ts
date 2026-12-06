// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Ambient TypeScript type contracts for Stratomicon external plugin UI modules.
 * Mirrors Stratomicon `frontend/contracts.d.ts` (including vertical viewport split and pane-aware tabs)
 * plus optional proposed System-FS and Shell overlay extensions (`docs/specs/stratomicon-host-api-extensions.md`).
 */

interface PlatformCapabilities {
    externalOpenSupported: boolean;
    fileChooserSupported: boolean;
    folderPickerSupported: boolean;
    iosArchitectedUntested: boolean;
    platform: string;
    revealInExplorerSupported: boolean;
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
    documents: unknown[];
    files: VaultFileEntry[];
    folders: string[];
    stats: {
        blockCount: number;
        brokenLinkCount: number;
        documentCount: number;
        linkCount: number;
        templateCount: number;
    };
    vaultPath: string;
}

interface ConfigScope {
    kind: string;
    name: string;
}

type ConfigValue = boolean | number | string | string[];

interface PluginDescriptor {
    active: boolean;
    approvedHostPermissions?: string[];
    description?: string;
    enabled: boolean;
    id: string;
    name: string;
    origin: string;
    packageFormat?: string;
    packageSha256?: string | null;
    permissions?: string[];
    required: boolean;
    riskCategory?: string;
    riskLabel?: string;
    riskLevel: string;
    status: string;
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
    copyVaultFile?: (sourceRelativePath: string, targetRelativePath: string) => Promise<VaultFileEntry | unknown>;
    deleteFolder?: (relativePath: string, options?: boolean | { recursive?: boolean }) => Promise<unknown>;
    deleteVaultFile?: (relativePath: string) => Promise<unknown>;
    moveFolder?: (oldRelativePath: string, newRelativePath: string) => Promise<unknown>;
    moveVaultFile: (oldRelativePath: string, newRelativePath: string) => Promise<{
        fileName: string;
        isNom: boolean;
        newRelativePath: string;
        oldRelativePath: string;
        sizeBytes: number;
    }>;
    renameFolder: (oldRelativePath: string, newName: string) => Promise<{
        folders: string[];
        movedDocumentCount: number;
        newRelativePath: string;
        oldRelativePath: string;
    }>;
}

interface PluginLogApi {
    debug: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<unknown>;
    error: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<unknown>;
    event: (
        level: string,
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<unknown>;
    info: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<unknown>;
    warn: (
        event: string,
        fields?: Record<string, unknown>,
        message?: string | null
    ) => Promise<unknown>;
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
        options?: { format?: string; jobId?: string }
    ) => Promise<SystemFsEntry | unknown>;
    copyEntries?: (
        sourcePaths: string[],
        targetDir: string,
        options?: { conflictPolicy?: string; jobId?: string }
    ) => Promise<SystemFsBatchOutcome[] | unknown>;
    createDirectory?: (parentPath: string, name: string) => Promise<SystemFsEntry | unknown>;
    createFile?: (parentPath: string, name: string) => Promise<SystemFsEntry | unknown>;
    deletePermanently?: (paths: string[], options?: { jobId?: string }) => Promise<null | unknown>;
    emptyTrash?: () => Promise<null | unknown>;
    getCapabilities?: () => SystemFsCapabilities | Promise<SystemFsCapabilities>;
    listDirectory?: (path: string, options?: { includeHidden?: boolean }) => Promise<SystemDirListing>;
    listOpenWithApps?: (path: string) => Promise<SystemAppInfo[]>;
    listPlaces?: () => Promise<SystemPlaceEntry[]>;
    listRecents?: (options?: { limit?: number }) => Promise<SystemFsEntry[]>;
    listTrash?: () => Promise<SystemTrashEntry[]>;
    moveEntries?: (
        sourcePaths: string[],
        targetDir: string,
        options?: { conflictPolicy?: string; jobId?: string }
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
        }
    ) => Promise<SystemFsEntry[]>;
    setExecutable?: (path: string, executable: boolean) => Promise<SystemFsEntry | unknown>;
    statPath?: (path: string) => Promise<SystemFsEntry | null>;
    trashEntries?: (paths: string[]) => Promise<null | unknown>;
    unwatchDirectory?: (watchId: string) => Promise<boolean | void>;
    watchDirectory?: (path: string) => Promise<string | null>;
}

interface ScopedPluginTransport {
    call: (command: string, argumentsObject?: Record<string, unknown>) => Promise<unknown>;
    createDocument?: (request: Record<string, unknown>) => Promise<unknown>;
    createEntity?: (request: Record<string, unknown>) => Promise<unknown>;
    createFolder?: (relativePath: string) => Promise<string[]>;
    deleteDocument?: (documentId: string) => Promise<unknown>;
    deleteEntity?: (entityId: string) => Promise<unknown>;
    hasEventStream?: boolean;
    invokePluginCommand?: (
        pluginId: string,
        command: string,
        payload?: Record<string, unknown>
    ) => Promise<unknown>;
    kind: string;
    listFolders?: () => Promise<string[]>;
    listVaultFiles?: () => Promise<VaultFileEntry[]>;
    openFileExternally?: (relativePath: string) => Promise<null>;
    openVaultFile?: (relativePath: string, mimeType?: string | null) => Promise<unknown>;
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
    readVaultFileBase64?: (relativePath: string) => Promise<{
        bytesBase64: string;
        fileName: string;
        mimeType: string;
        relativePath: string;
        sizeBytes: number;
    }>;
    resolvePluginAssetUrl: (pluginId: string, assetPath: string) => string | null;
    revealFileInExplorer?: (relativePath: string) => Promise<null>;
    saveRawTextFile?: (relativePath: string, content: string) => Promise<unknown>;
}

type ContextMenuItem =
    | {
          type: "separator";
      }
    | {
          checked?: boolean;
          children?: ContextMenuItem[];
          danger?: boolean;
          disabled?: boolean;
          icon?: string;
          label: string;
          onSelect?: () => void;
          shortcut?: string;
          type?: "item";
      };

type ViewportPaneId = "left" | "right";

interface ShellTabEntry {
    closable?: boolean;
    dirty?: boolean;
    icon?: string;
    id: string;
    kind?: string;
    title: string;
    tooltip?: string;
}

interface ShellTabPaneState {
    activeTabId: string | null;
    tabs: ShellTabEntry[];
}

interface ShellTabMoveRequest {
    sourcePaneId: ViewportPaneId;
    tabId: string;
    targetIndex: number;
    targetPaneId: ViewportPaneId;
}

interface ShellTabsState {
    onActivate?: (paneId: ViewportPaneId, tabId: string) => void;
    onClose?: (paneId: ViewportPaneId, tabId: string) => void;
    onContextMenu?: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void;
    onMoveTab?: (moveRequest: ShellTabMoveRequest) => void;
    onNewTab?: (paneId: ViewportPaneId) => void;
    panes: {
        left: ShellTabPaneState;
        right?: ShellTabPaneState | null;
    };
}

interface ShellViewportPaneMountContext {
    container: HTMLElement;
    paneId: ViewportPaneId;
}

interface ShellViewportLayout {
    focusedPaneId: ViewportPaneId;
    split: boolean;
    viewportId: string | null;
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
    ariaLabel: string;
    mount: (container: HTMLElement, close: () => void) => (() => void) | void;
    placement?: "top" | "bottom";
}

interface ShellPluginApi {
    activatePanelView: (side: "left" | "right", viewId: string) => boolean;
    activateViewport: (viewportId: string) => boolean;
    closeSettings: () => void;
    createIcon: (iconName: string, extraClass?: string) => Element;
    emit: (eventName: string, payload?: unknown) => void;
    getActivePanelViewId: (side: "left" | "right") => string | null;
    getActiveViewportId: () => string | null;
    getFocusedViewportPane?: () => ViewportPaneId;
    getPlatformCapabilities?: () => PlatformCapabilities | null;
    getTheme: () => string;
    getVaultSnapshot: () => VaultSnapshot | null;
    getViewportLayout?: () => ShellViewportLayout;
    isContextMenuOpen?: () => boolean;
    isModalOpen?: () => boolean;
    isPanelAvailable?: (side: "left" | "right") => boolean;
    isPanelOpen?: (side: "left" | "right") => boolean;
    isViewportSplit?: () => boolean;
    on: (eventName: string, handler: (payload?: unknown) => void) => () => void;
    openSettings: (tabId?: string) => void;
    registerPanelFooter: (
        side: "left" | "right",
        spec: {
            id: string;
            mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
            order?: number;
        }
    ) => () => void;
    registerPanelView: (
        side: "left" | "right",
        spec: {
            default?: boolean;
            icon?: string;
            id: string;
            mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
            onActivate?: () => void;
            order?: number;
            title?: string;
        }
    ) => () => void;
    registerRibbonAction: (spec: {
        icon?: string;
        id: string;
        isActive?: () => boolean;
        onClick: () => void;
        order?: number;
        placement?: "top" | "bottom";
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
    registerStatusItem: (spec: {
        align?: "left" | "right";
        id: string;
        mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
        order?: number;
    }) => () => void;
    registerTitlebarItem: (spec: {
        id: string;
        mount: (container: HTMLElement) => (() => void) | { dispose: () => void } | void;
        order?: number;
        pane?: ViewportPaneId;
    }) => () => void;
    registerViewport: (spec: {
        default?: boolean;
        id: string;
        mount: (
            mountContext: Readonly<ShellViewportPaneMountContext> | HTMLElement
        ) => (() => void) | { dispose: () => void } | void;
        onExternalFileDrop?: (payload: {
            clientX: number;
            clientY: number;
            paneId: ViewportPaneId;
            paths: string[];
        }) => void;
        onFocusPane?: (paneId: ViewportPaneId) => void;
        order?: number;
        splittable?: boolean;
        tabs?: boolean;
        title?: string;
    }) => () => void;
    setFocusedViewportPane?: (paneId: ViewportPaneId) => boolean;
    setPanelOpen: (side: "left" | "right", isOpen: boolean) => void;
    setStatus: (message: string, tone?: string, undoHandler?: (() => void) | null) => void;
    setTabsState?: (nextTabsState: ShellTabsState | null) => void;
    setTitlebarTitle: (title: string, paneId?: ViewportPaneId) => void;
    setViewportSplit?: (
        split: boolean,
        splitOptions?: { focusPane?: ViewportPaneId; ratio?: number }
    ) => boolean;
    showConfirm?: (spec: ShellDialogSpec) => Promise<boolean>;
    showContextMenu: (clientX: number, clientY: number, items: ContextMenuItem[]) => void;
    showDialog?: (spec: ShellDialogSpec) => { close: () => void };
    showPopover?: (spec: ShellPopoverSpec) => { close: () => void };
    showPrompt?: (spec: ShellPromptSpec) => Promise<string | null>;
}

interface ShellPluginContext {
    config: Readonly<PluginConfigApi>;
    documentObject: Document;
    files?: Readonly<PluginFilesApi>;
    globalObject?: Record<string, unknown>;
    log: Readonly<PluginLogApi>;
    plugin: PluginDescriptor;
    shell: ShellPluginApi;
    systemFs?: Readonly<SystemFsHostApi>;
    transport: Readonly<ScopedPluginTransport>;
}
