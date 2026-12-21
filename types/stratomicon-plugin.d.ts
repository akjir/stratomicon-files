// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Ambient TypeScript type contracts for Stratomicon external plugin UI modules.
 * Mirrors Stratomicon `frontend/types/*.d.ts` (`STRAT-PLUGIN 0.3.0`, `STRAT-UIKIT 0.1.0-draft`,
 * per-vault workspace session state, vertical viewport split, pane-aware tabs, and desktop System-FS host APIs).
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
    entities?: unknown[];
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
    clear: () => Promise<boolean>;
    isEnabled: () => boolean;
    load: () => Promise<WorkspaceStateEntry | null>;
    markDirty: () => void;
    registerProvider: (provider: PluginStateProvider) => () => void;
    runRestore: () => Promise<boolean>;
    save: (data: unknown, options?: { immediate?: boolean; version?: number }) => Promise<boolean>;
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
    splitRatio?: number;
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
    copyText?: (text: string) => Promise<boolean>;
    createIcon: (iconName: string, extraClass?: string) => Element;
    emit: (eventName: string, payload?: unknown) => void;
    getActivePanelViewId: (side: "left" | "right") => string | null;
    getActiveViewportId: () => string | null;
    getFocusedViewportPane?: () => ViewportPaneId;
    getPlatformCapabilities?: () => PlatformCapabilities | null;
    getTheme: () => string;
    getVaultEpoch?: () => number;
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
        canRestore?: () => boolean;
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
    readonly signal?: AbortSignal;
    state?: Readonly<PluginStateApi>;
    systemFs?: Readonly<SystemFsHostApi>;
    transport: Readonly<ScopedPluginTransport>;
    ui: Readonly<StratomiconUiApi>;
}

type UiChildInput =
    | Node
    | string
    | false
    | null
    | undefined
    | ReadonlyArray<Node | string | false | null | undefined>;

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
    className?: string;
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
    readonly radius: string;
    readonly radiusSm: string;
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
    type?: "email" | "number" | "search" | "text" | "url";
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
}

interface UiToolbarOptions {
    attrs?: Readonly<Record<string, string | null | undefined>>;
    center?: UiChildInput;
    className?: string | ReadonlyArray<string | false | null | undefined>;
    left?: UiChildInput;
    right?: UiChildInput;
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
    attach: (documentObject: Document, signal: AbortSignal) => void;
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

interface UiWorkspaceTab {
    history: UiWorkspaceLocation[];
    historyIndex: number;
    historyStates: Array<unknown>;
    id: string;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
}

interface UiWorkspacePaneTabState {
    activeTabId: string | null;
    tabs: UiWorkspaceTab[];
}

interface UiSplitWorkspaceOptions {
    cloneLocationData?: (data: Record<string, unknown>) => Record<string, unknown>;
    cloneTabState?: (
        state: Record<string, unknown>,
        location: UiWorkspaceLocation
    ) => Record<string, unknown>;
    createTabState?: (location: UiWorkspaceLocation) => Record<string, unknown>;
    defaultTitle?: string;
    isSameLocation?: (first: UiWorkspaceLocation, second: UiWorkspaceLocation) => boolean;
    maxHistoryEntries?: number;
    maxTabsPerPane?: number;
    onNavigateTab?: (
        tab: UiWorkspaceTab,
        location: UiWorkspaceLocation,
        reason: "back" | "forward" | "navigate" | "reuse"
    ) => void;
    tabIdPrefix?: string;
}

interface UiSplitWorkspaceTabCallbacks {
    defaultTitle?: string;
    mapTab?: (tab: UiWorkspaceTab, paneId: ViewportPaneId) => Partial<ShellTabEntry>;
    onActivate: (paneId: ViewportPaneId, tabId: string) => void;
    onClose: (paneId: ViewportPaneId, tabId: string) => void;
    onContextMenu?: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void;
    onMoveTab?: (moveRequest: ShellTabMoveRequest) => void;
    onNewTab: (paneId: ViewportPaneId) => void;
}

interface UiSerializedWorkspaceTab {
    history: UiWorkspaceLocation[];
    historyIndex: number;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
}

interface UiSerializedSplitWorkspace {
    focusedPaneId: ViewportPaneId;
    panes: {
        left: { activeTabIndex: number; tabs: UiSerializedWorkspaceTab[] };
        right: { activeTabIndex: number; tabs: UiSerializedWorkspaceTab[] };
    };
    split: boolean;
    version: 1;
}

interface UiSplitWorkspaceState {
    defaultLocation: UiWorkspaceLocation;
    focusedPaneId: ViewportPaneId;
    nextTabNumber: number;
    panes: {
        left: UiWorkspacePaneTabState;
        right: UiWorkspacePaneTabState;
    };
    split: boolean;
    tabIdPrefix: string;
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
    createSection: (documentObject: Document, options: UiSectionOptions) => UiSectionHandle;
    createSelect: (documentObject: Document, options: UiSelectOptions) => HTMLSelectElement;
    createSurface: (documentObject: Document, options?: UiSurfaceOptions) => HTMLElement;
    createTextarea: (documentObject: Document, options?: UiTextareaOptions) => HTMLTextAreaElement;
    createToggle: (documentObject: Document, options: UiToggleOptions) => UiToggleHandle;
    createToolbar: (documentObject: Document, options?: UiToolbarOptions) => HTMLElement;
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

interface StratomiconUiSplitWorkspaceApi {
    activateTab: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        tabId: string
    ) => boolean;
    buildShellTabsPayload: (
        workspace: UiSplitWorkspaceState,
        callbacks: UiSplitWorkspaceTabCallbacks
    ) => ShellTabsState;
    canGoBack: (tab: UiWorkspaceTab | null | undefined) => boolean;
    canGoForward: (tab: UiWorkspaceTab | null | undefined) => boolean;
    closeOtherTabs: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        keepTabId: string
    ) => boolean;
    closeSplit: (workspace: UiSplitWorkspaceState, keepPaneId?: ViewportPaneId) => boolean;
    closeTab: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        tabId: string,
        fallbackLocation?: UiWorkspaceLocationInput
    ) => { closed: boolean; splitChanged: boolean };
    createSplitWorkspace: (
        initialLocation: UiWorkspaceLocationInput,
        options?: UiSplitWorkspaceOptions | null
    ) => UiSplitWorkspaceState;
    getActiveTab: (workspace: UiSplitWorkspaceState, paneId: ViewportPaneId) => UiWorkspaceTab | null;
    getHistoryState: (workspace: UiSplitWorkspaceState, paneId: ViewportPaneId) => unknown;
    getOppositePaneId: (paneId: ViewportPaneId) => ViewportPaneId;
    getPane: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId
    ) => UiWorkspacePaneTabState | null;
    goBack: (workspace: UiSplitWorkspaceState, paneId: ViewportPaneId) => boolean;
    goForward: (workspace: UiSplitWorkspaceState, paneId: ViewportPaneId) => boolean;
    hydrateSplitWorkspace: (
        rawSnapshot: unknown,
        defaultLocation: UiWorkspaceLocationInput,
        options?:
            | (UiSplitWorkspaceOptions & {
                  hydrateTabState?: (
                      rawState: Record<string, unknown>,
                      location: UiWorkspaceLocation
                  ) => Record<string, unknown>;
                  reconcileLocation?: (location: UiWorkspaceLocation) => UiWorkspaceLocation | null;
              })
            | null
    ) => UiSplitWorkspaceState | null;
    moveTab: (
        workspace: UiSplitWorkspaceState,
        moveRequest: ShellTabMoveRequest
    ) => { moved: boolean; splitChanged: boolean };
    navigateTab: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        nextLocation: UiWorkspaceLocationInput,
        options?: { replaceHistory?: boolean }
    ) => UiWorkspaceTab | null;
    openSplit: (
        workspace: UiSplitWorkspaceState,
        rightLocation?: UiWorkspaceLocationInput | null
    ) => boolean;
    openTab: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        location?: UiWorkspaceLocationInput | null
    ) => UiWorkspaceTab;
    serializeSplitWorkspace: (
        workspace: UiSplitWorkspaceState,
        serializeOptions?: {
            serializeLocationData?: (
                data: Record<string, unknown>,
                location: UiWorkspaceLocation
            ) => Record<string, unknown>;
            serializeTabState?: (
                state: Record<string, unknown>,
                location: UiWorkspaceLocation
            ) => Record<string, unknown>;
        } | null
    ) => UiSerializedSplitWorkspace;
    setHistoryState: (
        workspace: UiSplitWorkspaceState,
        paneId: ViewportPaneId,
        nextState: unknown
    ) => void;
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
    readonly splitWorkspace: Readonly<StratomiconUiSplitWorkspaceApi>;
    readonly theme: Readonly<StratomiconUiThemeApi>;
    readonly version: string;
}
