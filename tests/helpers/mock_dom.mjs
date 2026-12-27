// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Minimal Mock DOM and ShellPluginContext harness for `stratomicon-files` Node tests.
 * Mirrors Stratomicon's 3-Region Tile App Shell (`STRAT-PLUGIN 0.4.0`), `windowShell`
 * opt-in drawers and header actions, isolated external sandbox async RPCs, and optional
 * desktop System-FS host capability API.
 */

import { STRATOMICON_UI } from "./stratomicon_ui.mjs";

const WHITESPACE_SPLIT_PATTERN = /\s+/;

/**
 * Minimal DOMTokenList mock synchronized with its owning element's className.
 */
export class MockClassList {
    /**
     * @param {MockElement} element Owning element.
     */
    constructor(element) {
        this.element = element;
        this.tokens = new Set();
    }

    add(...names) {
        for (const name of names) {
            if (name) {
                this.tokens.add(name);
            }
        }
        this.sync();
    }

    contains(name) {
        return this.tokens.has(name);
    }

    remove(...names) {
        for (const name of names) {
            this.tokens.delete(name);
        }
        this.sync();
    }

    setFromString(rawClassName) {
        this.tokens = new Set(
            String(rawClassName ?? "")
                .split(WHITESPACE_SPLIT_PATTERN)
                .filter(Boolean)
        );
    }

    sync() {
        this.element._className = [...this.tokens].join(" ");
    }

    toggle(name, force) {
        const shouldAdd = force === undefined ? !this.tokens.has(name) : Boolean(force);
        if (shouldAdd) {
            this.tokens.add(name);
        } else {
            this.tokens.delete(name);
        }
        this.sync();
        return shouldAdd;
    }
}

/**
 * Minimal DOM Node base class supporting elements, text nodes, and document fragments.
 */
export class MockNode {
    constructor(ownerDocument, nodeType, textValue = "") {
        this.ownerDocument = ownerDocument;
        this.nodeType = nodeType;
        this.parentNode = null;
        this.childNodes = [];
        this._textValue = textValue;
    }

    append(...nodes) {
        for (const node of nodes) {
            this.appendChild(node);
        }
    }

    appendChild(child) {
        if (typeof child === "string") {
            return this.appendChild(this.ownerDocument.createTextNode(child));
        }
        if (child.nodeType === 11) {
            const fragmentChildren = [...child.childNodes];
            for (const nested of fragmentChildren) {
                this.appendChild(nested);
            }
            return child;
        }
        if (child.parentNode) {
            child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
    }

    contains(other) {
        let current = other;
        while (current) {
            if (current === this) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    remove() {
        if (this.parentNode) {
            this.parentNode.removeChild(this);
        }
    }

    removeChild(child) {
        const index = this.childNodes.indexOf(child);
        if (index >= 0) {
            this.childNodes.splice(index, 1);
            child.parentNode = null;
        }
        return child;
    }

    replaceChildren(...nodes) {
        for (const existing of [...this.childNodes]) {
            existing.parentNode = null;
        }
        this.childNodes.length = 0;
        for (const node of nodes) {
            this.appendChild(node);
        }
    }

    get textContent() {
        if (this.nodeType === 3) {
            return this._textValue;
        }
        return this.childNodes.map((child) => child.textContent).join("");
    }

    set textContent(nextValue) {
        const normalized = String(nextValue ?? "");
        if (this.nodeType === 3) {
            this._textValue = normalized;
            return;
        }
        for (const existing of [...this.childNodes]) {
            existing.parentNode = null;
        }
        this.childNodes.length = 0;
        if (normalized.length > 0) {
            this.appendChild(this.ownerDocument.createTextNode(normalized));
        }
    }
}

/**
 * Minimal Mock HTML/SVG Element with event dispatch, attributes, geometry, focus, and selectors.
 */
export class MockElement extends MockNode {
    constructor(ownerDocument, tagName, namespaceUri = null) {
        super(ownerDocument, 1);
        this.tagName = String(tagName).toUpperCase();
        this.namespaceURI = namespaceUri;
        this._className = "";
        this.classList = new MockClassList(this);
        this.attributes = new Map();
        this.dataset = {};
        this.listeners = new Map();
        this.style = {};
        this.hidden = false;
        this.disabled = false;
        this.checked = false;
        this.value = "";
        this.type = "";
        this.placeholder = "";
        this.title = "";
        this.tabIndex = -1;
        this.scrollTop = 0;
        this.scrollHeight = 400;
        this.clientWidth = 0;
        this.clientHeight = 400;
        this.selectionStart = 0;
        this.selectionEnd = 0;
        this._rect = { bottom: 40, height: 40, left: 0, right: 200, top: 0, width: 200 };
    }

    get className() {
        return this._className;
    }

    set className(nextClassName) {
        this._className = String(nextClassName ?? "");
        this.classList.setFromString(this._className);
    }

    get children() {
        return this.childNodes.filter((node) => node.nodeType === 1);
    }

    addEventListener(eventName, handler, options) {
        let bucket = this.listeners.get(eventName);
        if (!bucket) {
            bucket = new Set();
            this.listeners.set(eventName, bucket);
        }
        bucket.add(handler);
        if (options && typeof options === "object" && options.signal) {
            const signal = options.signal;
            if (signal.aborted) {
                bucket.delete(handler);
            } else {
                signal.addEventListener("abort", () => bucket.delete(handler), { once: true });
            }
        }
    }

    removeEventListener(eventName, handler) {
        const bucket = this.listeners.get(eventName);
        if (bucket) {
            bucket.delete(handler);
        }
    }

    dispatchEvent(event) {
        const eventObject = {
            altKey: false,
            button: 0,
            clientX: 0,
            clientY: 0,
            ctrlKey: false,
            defaultPrevented: false,
            key: "",
            metaKey: false,
            pointerId: 1,
            preventDefault() {
                this.defaultPrevented = true;
            },
            shiftKey: false,
            stopPropagation() {
                this._stopped = true;
            },
            target: this,
            ...event,
        };
        let current = this;
        while (current) {
            if (current.listeners) {
                const bucket = current.listeners.get(eventObject.type);
                if (bucket) {
                    eventObject.currentTarget = current;
                    for (const handler of [...bucket]) {
                        handler(eventObject);
                    }
                }
            }
            if (eventObject._stopped) {
                break;
            }
            current = current.parentNode;
        }
        return !eventObject.defaultPrevented;
    }

    click() {
        if (this.disabled) {
            return;
        }
        this.dispatchEvent({ type: "click" });
    }

    focus() {
        this.ownerDocument.activeElement = this;
    }

    blur() {
        if (this.ownerDocument.activeElement === this) {
            this.ownerDocument.activeElement = this.ownerDocument.body;
        }
    }

    select() {
        this.selectionStart = 0;
        this.selectionEnd = this.value.length;
    }

    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
    }

    getBoundingClientRect() {
        return { ...this._rect };
    }

    setBoundingRect(rect) {
        this._rect = { ...this._rect, ...rect };
    }

    setPointerCapture() {}

    releasePointerCapture() {}

    scrollIntoView() {}

    setAttribute(name, value) {
        const normalized = String(value);
        this.attributes.set(name, normalized);
        if (name === "class") {
            this.className = normalized;
        }
        if (name === "title") {
            this.title = normalized;
        }
        if (name.startsWith("data-")) {
            const camel = name
                .slice(5)
                .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            this.dataset[camel] = normalized;
        }
    }

    getAttribute(name) {
        if (name === "class") {
            return this._className;
        }
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
        this.attributes.delete(name);
        if (name.startsWith("data-")) {
            const camel = name
                .slice(5)
                .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            this.dataset[camel] = undefined;
        }
    }

    matches(selector) {
        const trimmed = String(selector ?? "").trim();
        if (trimmed.includes(",")) {
            return trimmed.split(",").some((part) => this.matches(part));
        }
        if (trimmed.startsWith(".")) {
            return this.classList.contains(trimmed.slice(1));
        }
        const attrMatch = /^\[([a-z0-9-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]$/i.exec(trimmed);
        if (attrMatch) {
            const attrName = attrMatch[1];
            const expectedValue = attrMatch[2] ?? attrMatch[3];
            if (!this.attributes.has(attrName)) {
                return false;
            }
            return expectedValue === undefined || this.attributes.get(attrName) === expectedValue;
        }
        return this.tagName.toLowerCase() === trimmed.toLowerCase();
    }

    closest(selector) {
        let current = this;
        while (current && current.nodeType === 1) {
            if (current.matches(selector)) {
                return current;
            }
            current = current.parentNode;
        }
        return null;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
        const results = [];
        const stack = [...this.children].reverse();
        while (stack.length > 0) {
            const current = stack.pop();
            if (current.matches(selector)) {
                results.push(current);
            }
            const children = current.children;
            for (let index = children.length - 1; index >= 0; index -= 1) {
                stack.push(children[index]);
            }
        }
        return results;
    }
}

/**
 * Minimal Mock Document factory supporting safe DOM and SVG creation without HTML parsing sinks.
 */
export class MockDocument {
    constructor() {
        this.documentElement = new MockElement(this, "html");
        this.body = new MockElement(this, "body");
        this.documentElement.appendChild(this.body);
        this.activeElement = this.body;
        this.visibilityState = "visible";
        this.listeners = new Map();
    }

    addEventListener(eventName, handler, options) {
        this.body.addEventListener(eventName, handler, options);
    }

    removeEventListener(eventName, handler) {
        this.body.removeEventListener(eventName, handler);
    }

    dispatchEvent(event) {
        return this.body.dispatchEvent(event);
    }

    createDocumentFragment() {
        return new MockNode(this, 11);
    }

    createElement(tagName) {
        return new MockElement(this, tagName);
    }

    createElementNS(namespaceUri, tagName) {
        return new MockElement(this, tagName, namespaceUri);
    }

    createTextNode(textValue) {
        return new MockNode(this, 3, String(textValue ?? ""));
    }
}

/**
 * Creates a deterministic mocked `ShellPluginContext` mirroring Stratomicon's Tile App Shell,
 * `windowShell` drawers/header actions, isolated external sandbox RPCs, and optional System-FS host.
 * @param {object} [options] Optional initial vault files, folders, systemFs mock, and capabilities.
 */
export function createMockPluginContext(options = {}) {
    const documentObject = new MockDocument();
    const eventListeners = new Map();
    const registered = {
        commands: [],
        drawers: { bottom: [], left: [], right: [] },
        settingsSections: [],
        windowTypes: [],
    };
    const statusHistory = [];
    const logEntries = [];
    const movedFiles = [];
    const renamedFolders = [];
    const createdFolders = [];
    const createdRawTextFiles = [];
    const deletedDocuments = [];
    const revealedFiles = [];
    const openedExternally = [];
    const openedVaultFiles = [];
    const savedRawTextFiles = [];
    const copiedClipboard = [];
    const spawnedWindows = [];
    const configStore = new Map(Object.entries(options.initialConfig ?? {}));
    const vaultContents = new Map(Object.entries(options.fileContents ?? {}));

    let modalOpen = Boolean(options.modalOpen);
    let settingsClosedCount = 0;
    let currentFiles = Array.isArray(options.files) ? [...options.files] : [];
    let currentFolders = Array.isArray(options.folders) ? [...options.folders] : [];
    let currentVaultPath = options.vaultPath ?? "/home/stefan/Vault";
    let currentVaultEpoch = Number.isInteger(options.initialVaultEpoch) ? options.initialVaultEpoch : 1;
    let hostStateEnabled = options.initialHostStateEnabled !== false;
    let hostStateDirtyCount = 0;
    let registeredStateProvider = null;
    let storedHostState = options.initialHostState ?? null;
    let nextWindowNumber = 1;
    /** @type {ActiveMockWindow | null} */
    let activeWindow = null;
    let activeSettingsCleanup = null;
    const settingsHost = documentObject.createElement("div");
    settingsHost.setAttribute("data-mock-settings-host", "true");
    documentObject.body.appendChild(settingsHost);

    const platformCapabilities = options.platformCapabilities ?? {
        clipboardWriteSupported: true,
        embeddedServerSupported: false,
        externalOpenSupported: true,
        isDesktop: true,
        isMobile: false,
        nativeDialogSupported: true,
        os: "linux",
        platform: "linux",
    };

    const pluginDescriptor = {
        active: true,
        approvedHostPermissions: options.systemFs
            ? ["os:launch", "system_fs:read", "system_fs:trash", "system_fs:write"]
            : [],
        enabled: true,
        id: "stratomicon-files",
        name: "Stratomicon files",
        origin: "external",
        permissions: [
            "config:read",
            "config:write",
            "file:read",
            "file:write",
            "system_fs:read",
            "system_fs:write",
            "system_fs:trash",
            "os:launch",
        ],
        required: false,
        riskLevel: "high",
        status: options.pluginStatus ?? "active",
        version: "0.1.0",
        wasmDeclared: false,
        wasmMode: "none",
    };

    const runCleanup = (handle) => {
        if (typeof handle === "function") {
            handle();
        } else if (handle && typeof handle.dispose === "function") {
            handle.dispose();
        }
    };

    const unmountWindow = () => {
        if (!activeWindow) {
            return;
        }
        const closing = activeWindow;
        activeWindow = null;
        closing.abortController.abort();
        runCleanup(closing.mountCleanup);
        for (const cleanup of closing.drawerCleanups) {
            runCleanup(cleanup);
        }
        closing.drawerCleanups.length = 0;
        closing.windowContainer.remove();
        closing.drawerHosts.left.remove();
        closing.drawerHosts.right.remove();
        closing.drawerHosts.bottom.remove();
        registered.drawers.left.length = 0;
        registered.drawers.right.length = 0;
        registered.drawers.bottom.length = 0;
    };

    const mountWindow = (mountOptions = {}) => {
        const typeSpec =
            registered.windowTypes.find((entry) => entry.id === (mountOptions.slotId ?? "files-browser")) ??
            registered.windowTypes[0] ??
            null;
        if (!typeSpec) {
            throw new Error("No registered window type found for mock mountWindow().");
        }
        unmountWindow();
        const windowId = mountOptions.windowId ?? `win-${nextWindowNumber++}`;
        const abortController = new AbortController();
        const windowContainer = documentObject.createElement("div");
        windowContainer.setAttribute("data-mock-window-id", windowId);
        const drawerHosts = {
            bottom: documentObject.createElement("aside"),
            left: documentObject.createElement("aside"),
            right: documentObject.createElement("aside"),
        };
        drawerHosts.left.setAttribute("data-mock-drawer", "left");
        drawerHosts.right.setAttribute("data-mock-drawer", "right");
        drawerHosts.bottom.setAttribute("data-mock-drawer", "bottom");
        documentObject.body.append(drawerHosts.left, windowContainer, drawerHosts.right, drawerHosts.bottom);

        const drawerCleanups = [];
        const externalDropHandlers = new Set();
        const captureCloseHandlers = new Set();
        const beforeCloseGuards = new Set();
        const headerState = {
            actions: [],
            badge: null,
            dirty: false,
            icon: typeSpec.icon ?? "folder",
            subtitle: null,
            title: typeSpec.title ?? "Stratomicon files",
        };
        const drawerOpenState = {
            bottom: Boolean(mountOptions.initialDrawerState?.bottomOpen),
            left: mountOptions.initialDrawerState?.leftOpen ?? true,
            right: mountOptions.initialDrawerState?.rightOpen ?? true,
        };

        const windowShell = Object.freeze({
            activateDrawerView() {},
            async close() {
                unmountWindow();
                return true;
            },
            async focus() {
                return true;
            },
            getMetrics() {
                return {
                    drawerMode: "docked",
                    height: 800,
                    sizeClass: "wide",
                    width: 1200,
                };
            },
            onBeforeClose(guard) {
                beforeCloseGuards.add(guard);
                return () => beforeCloseGuards.delete(guard);
            },
            onCaptureCloseState(handler) {
                captureCloseHandlers.add(handler);
                return () => captureCloseHandlers.delete(handler);
            },
            onExternalFileDrop(handler) {
                externalDropHandlers.add(handler);
                return () => externalDropHandlers.delete(handler);
            },
            registerDrawerView(side, spec) {
                const bucket = registered.drawers[side];
                if (!bucket) {
                    return () => {};
                }
                bucket.push(spec);
                let cleanup = null;
                if (drawerOpenState[side] !== false) {
                    cleanup = spec.mount(drawerHosts[side], { signal: abortController.signal }) ?? null;
                    if (cleanup) {
                        drawerCleanups.push(cleanup);
                    }
                }
                return () => {
                    const index = bucket.indexOf(spec);
                    if (index >= 0) {
                        bucket.splice(index, 1);
                    }
                    runCleanup(cleanup);
                    cleanup = null;
                };
            },
            setDirty(dirty) {
                headerState.dirty = Boolean(dirty);
            },
            setDrawerOpen(side, open) {
                drawerOpenState[side] = Boolean(open);
            },
            setHeaderActions(actions) {
                headerState.actions = Array.isArray(actions) ? [...actions] : [];
            },
            setHeaderBadge(text, tone = "info") {
                headerState.badge = text ? { text, tone } : null;
            },
            setIcon(iconName) {
                headerState.icon = String(iconName ?? "");
            },
            setSubtitle(subtitle) {
                headerState.subtitle = typeof subtitle === "string" ? subtitle : null;
            },
            setTitle(title) {
                headerState.title = String(title ?? "");
            },
        });

        const mountCleanup =
            typeSpec.mount(
                Object.freeze({
                    container: windowContainer,
                    launchParams: mountOptions.launchParams ?? null,
                    restoredState: mountOptions.restoredState ?? null,
                    signal: abortController.signal,
                    windowId,
                    windowShell,
                    workspaceId: mountOptions.workspaceId ?? 1,
                })
            ) ?? null;

        activeWindow = {
            abortController,
            beforeCloseGuards,
            captureCloseHandlers,
            drawerCleanups,
            drawerHosts,
            externalDropHandlers,
            headerState,
            mountCleanup,
            windowContainer,
            windowId,
            windowShell,
        };
        return {
            captureCloseState() {
                let captured = null;
                for (const handler of captureCloseHandlers) {
                    const next = handler();
                    if (next !== undefined) {
                        captured = next;
                    }
                }
                return captured;
            },
            close: unmountWindow,
            drawerHosts,
            headerState,
            windowContainer,
            windowId,
            windowShell,
        };
    };

    const mountSettings = () => {
        runCleanup(activeSettingsCleanup);
        activeSettingsCleanup = null;
        settingsHost.replaceChildren();
        const section = registered.settingsSections[0] ?? null;
        if (!section) {
            throw new Error("No registered settings section found for mock mountSettings().");
        }
        activeSettingsCleanup = section.mount(settingsHost) ?? null;
        return () => {
            runCleanup(activeSettingsCleanup);
            activeSettingsCleanup = null;
            settingsHost.replaceChildren();
        };
    };

    const shell = {
        async closeSettings() {
            settingsClosedCount += 1;
            return true;
        },
        async closeWindow(windowId) {
            if (activeWindow && activeWindow.windowId === windowId) {
                unmountWindow();
                return true;
            }
            return false;
        },
        createIcon(iconName, extraClass = "") {
            const icon = documentObject.createElement("span");
            icon.className = `mock-icon ${extraClass}`.trim();
            icon.setAttribute("data-icon", iconName);
            return icon;
        },
        emit(eventName, payload) {
            if (typeof eventName !== "string" || !eventName.startsWith(`${pluginDescriptor.id}:`)) {
                throw new Error(`Reserved event emission should not be called by plugin: ${eventName}`);
            }
            emitEvent(eventName, payload);
        },
        async focusWindow() {
            return true;
        },
        async getFocusedWindowId() {
            return activeWindow?.windowId ?? null;
        },
        async getOpenWindows() {
            if (!activeWindow) {
                return [];
            }
            return [
                {
                    dirty: activeWindow.headerState.dirty,
                    icon: activeWindow.headerState.icon,
                    pluginId: pluginDescriptor.id,
                    title: activeWindow.headerState.title,
                    typeId: `${pluginDescriptor.id}:files-browser`,
                    windowId: activeWindow.windowId,
                    workspaceId: 1,
                },
            ];
        },
        async getPlatformCapabilities() {
            return { ...platformCapabilities };
        },
        getTheme() {
            return "dark";
        },
        getVaultEpoch() {
            return currentVaultEpoch;
        },
        async getVaultSnapshot() {
            return {
                documents: [],
                fileCount: currentFiles.length,
                files: [...currentFiles],
                folders: [...currentFolders],
                vaultName: currentVaultPath.split(/[\\/]/).pop() ?? "Vault",
                vaultPath: currentVaultPath,
            };
        },
        isModalOpen() {
            return modalOpen;
        },
        async notify(message, tone = "info") {
            statusHistory.push({ message, tone });
            return true;
        },
        on(eventName, handler) {
            let bucket = eventListeners.get(eventName);
            if (!bucket) {
                bucket = new Set();
                eventListeners.set(eventName, bucket);
            }
            bucket.add(handler);
            return () => {
                bucket.delete(handler);
            };
        },
        async openSettings() {
            return true;
        },
        async openVaultFile(relativePath) {
            openedVaultFiles.push(relativePath);
            return true;
        },
        registerCommand(spec) {
            registered.commands.push(spec);
            return () => {
                const index = registered.commands.indexOf(spec);
                if (index >= 0) {
                    registered.commands.splice(index, 1);
                }
            };
        },
        registerSettingsSection(spec) {
            registered.settingsSections.push(spec);
            return () => {
                const index = registered.settingsSections.indexOf(spec);
                if (index >= 0) {
                    registered.settingsSections.splice(index, 1);
                }
            };
        },
        registerWindowType(spec) {
            registered.windowTypes.push(spec);
            return () => {
                const index = registered.windowTypes.indexOf(spec);
                if (index >= 0) {
                    registered.windowTypes.splice(index, 1);
                }
            };
        },
        async spawnWindow(typeId, spawnOptions = {}) {
            spawnedWindows.push({ spawnOptions, typeId });
            const mounted = mountWindow({ launchParams: spawnOptions?.launchParams ?? null });
            return mounted.windowId;
        },
    };
    if (options.disableOpenVaultFile) {
        delete shell.openVaultFile;
    }
    if (typeof options.copyText === "function") {
        shell.copyText = options.copyText;
    }

    const transport = {
        async call() {
            throw new Error("Unexpected raw transport.call");
        },
        async createFolder(relativePath) {
            createdFolders.push(relativePath);
            if (!currentFolders.includes(relativePath)) {
                currentFolders.push(relativePath);
            }
            return [...currentFolders];
        },
        async deleteDocument(documentId) {
            deletedDocuments.push(documentId);
            currentFiles = currentFiles.filter((entry) => entry.documentId !== documentId);
            return {};
        },
        kind: "plugin-bridge/1",
        async listFolders() {
            if (typeof options.listFolders === "function") {
                return options.listFolders();
            }
            return [...currentFolders];
        },
        async listVaultFiles() {
            if (typeof options.listVaultFiles === "function") {
                return options.listVaultFiles();
            }
            return [...currentFiles];
        },
        async openFileExternally(relativePath) {
            openedExternally.push(relativePath);
            return null;
        },
        async readVaultFileBase64(relativePath) {
            const rawText = vaultContents.get(relativePath) ?? "";
            return {
                bytesBase64: Buffer.from(rawText, "utf8").toString("base64"),
                fileName: relativePath.split("/").pop() ?? "",
                mimeType: "application/octet-stream",
                relativePath,
                sizeBytes: Buffer.byteLength(rawText, "utf8"),
            };
        },
        resolvePluginAssetUrl() {
            return null;
        },
        async saveRawTextFile(relativePath, content) {
            savedRawTextFiles.push({ content, relativePath });
            vaultContents.set(relativePath, content);
            const existing = currentFiles.find((entry) => entry.relativePath === relativePath);
            if (!existing) {
                currentFiles.push({
                    documentId: null,
                    fileName: relativePath.split("/").pop() ?? relativePath,
                    isNom: relativePath.endsWith(".nom"),
                    relativePath,
                    sizeBytes: Buffer.byteLength(content, "utf8"),
                });
            }
            return { content, relativePath };
        },
    };
    if (options.allowRevealInExplorer) {
        transport.revealFileInExplorer = async (relativePath) => {
            revealedFiles.push(relativePath);
            return null;
        };
    }

    const filesApi = {
        async createRawTextFile(relativePath, content = "") {
            createdRawTextFiles.push({ content, relativePath });
            savedRawTextFiles.push({ content, relativePath });
            vaultContents.set(relativePath, content);
            const existing = currentFiles.find((entry) => entry.relativePath === relativePath);
            if (!existing) {
                currentFiles.push({
                    documentId: null,
                    fileName: relativePath.split("/").pop() ?? relativePath,
                    isNom: relativePath.endsWith(".nom"),
                    relativePath,
                    sizeBytes: Buffer.byteLength(content, "utf8"),
                });
            }
            return { content, relativePath };
        },
        async moveVaultFile(oldPath, newPath) {
            movedFiles.push({ newPath, oldPath });
            currentFiles = currentFiles.map((entry) =>
                entry.relativePath === oldPath
                    ? {
                          ...entry,
                          fileName: newPath.split("/").pop(),
                          relativePath: newPath,
                      }
                    : entry
            );
            return {
                fileName: newPath.split("/").pop(),
                isNom: newPath.endsWith(".nom"),
                newRelativePath: newPath,
                oldRelativePath: oldPath,
                sizeBytes: 0,
            };
        },
        async renameFolder(oldRelativePath, newName) {
            renamedFolders.push({ newName, oldRelativePath });
            const slashIndex = oldRelativePath.lastIndexOf("/");
            const parent = slashIndex >= 0 ? oldRelativePath.slice(0, slashIndex) : "";
            const newRelativePath = parent ? `${parent}/${newName}` : newName;
            currentFolders = currentFolders.map((folder) => {
                if (folder === oldRelativePath) {
                    return newRelativePath;
                }
                if (folder.startsWith(`${oldRelativePath}/`)) {
                    return `${newRelativePath}${folder.slice(oldRelativePath.length)}`;
                }
                return folder;
            });
            currentFiles = currentFiles.map((entry) => {
                if (entry.relativePath.startsWith(`${oldRelativePath}/`)) {
                    return {
                        ...entry,
                        relativePath: `${newRelativePath}${entry.relativePath.slice(oldRelativePath.length)}`,
                    };
                }
                return entry;
            });
            return {
                folders: [...currentFolders],
                movedDocumentCount: 0,
                newRelativePath,
                oldRelativePath,
            };
        },
    };

    const config = {
        async get(_scope, key = null) {
            if (key === null) {
                return Object.fromEntries(configStore.entries());
            }
            return configStore.has(key) ? configStore.get(key) : null;
        },
        async removeOption(key) {
            configStore.delete(key);
            return Object.fromEntries(configStore.entries());
        },
        async setOption(key, value) {
            configStore.set(key, value);
            return Object.fromEntries(configStore.entries());
        },
    };

    const log = {
        async debug(event, fields = {}, message = null) {
            logEntries.push({ event, fields, level: "debug", message });
            return { recorded: true };
        },
        async error(event, fields = {}, message = null) {
            logEntries.push({ event, fields, level: "error", message });
            return { recorded: true };
        },
        async event(level, event, fields = {}, message = null) {
            logEntries.push({ event, fields, level, message });
            return { recorded: true };
        },
        async info(event, fields = {}, message = null) {
            logEntries.push({ event, fields, level: "info", message });
            return { recorded: true };
        },
        async warn(event, fields = {}, message = null) {
            logEntries.push({ event, fields, level: "warn", message });
            return { recorded: true };
        },
    };

    const mockGlobalObject = {
        addEventListener: documentObject.addEventListener.bind(documentObject),
        innerHeight: 900,
        innerWidth: 1400,
        navigator: {
            clipboard: {
                async writeText(text) {
                    copiedClipboard.push(text);
                },
            },
        },
        removeEventListener: documentObject.removeEventListener.bind(documentObject),
    };

    function emitEvent(eventName, payload) {
        const bucket = eventListeners.get(eventName);
        if (!bucket) {
            return;
        }
        for (const handler of [...bucket]) {
            handler(payload);
        }
    }

    const contextObject = {
        config,
        documentObject,
        files: filesApi,
        globalObject: mockGlobalObject,
        log,
        plugin: pluginDescriptor,
        shell,
        transport,
        ui: "ui" in options ? options.ui : STRATOMICON_UI,
    };
    if (options.signal) {
        contextObject.signal = options.signal;
    }
    if (options.systemFs) {
        contextObject.systemFs = options.systemFs;
    }
    if (options.state) {
        contextObject.state = options.state;
    } else if (options.enableHostState) {
        contextObject.state = Object.freeze({
            async clear() {
                storedHostState = null;
                return true;
            },
            isEnabled: () => hostStateEnabled,
            async load() {
                return hostStateEnabled && storedHostState
                    ? JSON.parse(JSON.stringify(storedHostState))
                    : null;
            },
            markDirty() {
                if (hostStateEnabled) {
                    hostStateDirtyCount += 1;
                }
            },
            registerProvider(provider) {
                registeredStateProvider = provider;
                return () => {
                    if (registeredStateProvider === provider) {
                        registeredStateProvider = null;
                    }
                };
            },
            async runRestore() {
                if (!registeredStateProvider) {
                    return false;
                }
                if (!hostStateEnabled || !storedHostState) {
                    await registeredStateProvider.resetToDefault?.();
                    return false;
                }
                const result = await registeredStateProvider.restore(
                    JSON.parse(JSON.stringify(storedHostState))
                );
                if (result === false) {
                    await registeredStateProvider.resetToDefault?.();
                    storedHostState = null;
                    return false;
                }
                return true;
            },
            async save(data, saveOptions = {}) {
                if (!hostStateEnabled) {
                    return false;
                }
                storedHostState = {
                    data: JSON.parse(JSON.stringify(data)),
                    updatedUtc: null,
                    version: Number.isInteger(saveOptions?.version) ? saveOptions.version : 1,
                };
                return true;
            },
        });
    }

    return {
        captureCloseState() {
            if (!activeWindow) {
                return null;
            }
            let captured = null;
            for (const handler of activeWindow.captureCloseHandlers) {
                const next = handler();
                if (next !== undefined) {
                    captured = next;
                }
            }
            return captured;
        },
        configStore,
        context: contextObject,
        copiedClipboard,
        createdFolders,
        createdRawTextFiles,
        deletedDocuments,
        emitEvent,
        eventListeners,
        getActiveWindow: () => activeWindow,
        getContextMenuRoot: () => documentObject.body.querySelector('[data-sf-context-menu="true"]'),
        getDrawerHost: (side) => activeWindow?.drawerHosts?.[side] ?? null,
        getHeaderState: () => activeWindow?.headerState ?? null,
        getHostStateDirtyCount: () => hostStateDirtyCount,
        getPaneRoot: (paneId) =>
            activeWindow?.windowContainer?.querySelector(`[data-sf-pane="${paneId}"]`) ?? null,
        getRegisteredStateProvider: () => registeredStateProvider,
        getSettingsClosedCount: () => settingsClosedCount,
        getStoredHostState: () => storedHostState,
        getWindowContainer: () => activeWindow?.windowContainer ?? null,
        logEntries,
        mountSettings,
        mountWindow,
        movedFiles,
        openedExternally,
        openedVaultFiles,
        registered,
        renamedFolders,
        revealedFiles,
        savedRawTextFiles,
        setFiles(nextFiles) {
            currentFiles = [...nextFiles];
        },
        setFolders(nextFolders) {
            currentFolders = [...nextFolders];
        },
        setHostStateEnabled(nextEnabled) {
            hostStateEnabled = Boolean(nextEnabled);
            emitEvent("session-state:changed", { enabled: hostStateEnabled });
        },
        setModalOpen(nextModalOpen) {
            modalOpen = Boolean(nextModalOpen);
        },
        setVaultContext({ vaultEpoch: nextEpoch, vaultPath: nextPath }) {
            if (typeof nextPath === "string") {
                currentVaultPath = nextPath;
            }
            if (Number.isInteger(nextEpoch)) {
                currentVaultEpoch = nextEpoch;
            }
        },
        settingsHost,
        spawnedWindows,
        statusHistory,
        triggerExternalFileDrop(payload) {
            if (!activeWindow) {
                return;
            }
            for (const handler of activeWindow.externalDropHandlers) {
                handler(payload);
            }
        },
        triggerHostStateReset() {
            return registeredStateProvider?.resetToDefault?.();
        },
        triggerHostStateRestore(saved) {
            return registeredStateProvider?.restore?.(saved);
        },
        unmountWindow,
        vaultContents,
    };
}
