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
        this.captureListeners = new Map();
        this.bubbleListeners = new Map();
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
        this.alt = "";
        this.decoding = "auto";
        this.draggable = true;
        this.selectionStart = 0;
        this.selectionEnd = 0;
        this._rect = { bottom: 40, height: 40, left: 0, right: 200, top: 0, width: 200 };
    }

    get isConnected() {
        let current = this;
        while (current) {
            if (current === this.ownerDocument?.documentElement) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    get src() {
        return this.attributes.get("src") ?? "";
    }

    set src(nextValue) {
        this.attributes.set("src", String(nextValue ?? ""));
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
        const isCapture =
            options === true || Boolean(options && typeof options === "object" && options.capture);
        const phaseMap = isCapture ? this.captureListeners : this.bubbleListeners;
        let phaseBucket = phaseMap.get(eventName);
        if (!phaseBucket) {
            phaseBucket = new Set();
            phaseMap.set(eventName, phaseBucket);
        }
        phaseBucket.add(handler);
        let bucket = this.listeners.get(eventName);
        if (!bucket) {
            bucket = new Set();
            this.listeners.set(eventName, bucket);
        }
        bucket.add(handler);
        if (options && typeof options === "object" && options.signal) {
            const signal = options.signal;
            const removeBound = () => this.removeEventListener(eventName, handler, isCapture);
            if (signal.aborted) {
                removeBound();
            } else {
                signal.addEventListener("abort", removeBound, { once: true });
            }
        }
    }

    removeEventListener(eventName, handler, options) {
        if (options === undefined) {
            this.captureListeners.get(eventName)?.delete(handler);
            this.bubbleListeners.get(eventName)?.delete(handler);
            this.listeners.get(eventName)?.delete(handler);
            return;
        }
        const isCapture =
            options === true || Boolean(options && typeof options === "object" && options.capture);
        const phaseMap = isCapture ? this.captureListeners : this.bubbleListeners;
        phaseMap.get(eventName)?.delete(handler);
        const stillInCapture = this.captureListeners.get(eventName)?.has(handler) ?? false;
        const stillInBubble = this.bubbleListeners.get(eventName)?.has(handler) ?? false;
        if (!stillInCapture && !stillInBubble) {
            this.listeners.get(eventName)?.delete(handler);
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
            stopImmediatePropagation() {
                this._immediateStopped = true;
                this._stopped = true;
            },
            stopPropagation() {
                this._stopped = true;
            },
            target: this,
            ...event,
        };
        const path = [];
        let cursor = this;
        while (cursor) {
            path.push(cursor);
            cursor = cursor.parentNode;
        }
        // Capture phase: outermost ancestor down to target.
        for (let index = path.length - 1; index >= 0; index -= 1) {
            const current = path[index];
            const captureBucket = current.captureListeners?.get(eventObject.type);
            if (captureBucket && captureBucket.size > 0) {
                eventObject.currentTarget = current;
                for (const handler of [...captureBucket]) {
                    handler(eventObject);
                    if (eventObject._immediateStopped) {
                        break;
                    }
                }
            }
            if (eventObject._stopped) {
                return !eventObject.defaultPrevented;
            }
        }
        // Bubble phase: target up to outermost ancestor.
        for (let index = 0; index < path.length; index += 1) {
            const current = path[index];
            const bubbleBucket = current.bubbleListeners?.get(eventObject.type);
            if (bubbleBucket && bubbleBucket.size > 0) {
                eventObject.currentTarget = current;
                for (const handler of [...bubbleBucket]) {
                    handler(eventObject);
                    if (eventObject._immediateStopped) {
                        break;
                    }
                }
            }
            if (eventObject._stopped) {
                break;
            }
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

    removeEventListener(eventName, handler, options) {
        this.body.removeEventListener(eventName, handler, options);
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
        actions: [],
        commands: [],
        drawers: { bottom: [], left: [], right: [] },
        settingsSections: [],
        windowTypes: [],
    };
    const openedContextMenus = [];
    const focusedWindows = [];
    let hostMenuElement = null;
    let hostSubmenuElement = null;
    let hostMenuAbort = null;

    const closeHostSubmenu = () => {
        if (hostSubmenuElement) {
            hostSubmenuElement.remove();
            hostSubmenuElement = null;
        }
    };

    const closeHostContextMenu = () => {
        closeHostSubmenu();
        if (hostMenuAbort) {
            hostMenuAbort.abort();
            hostMenuAbort = null;
        }
        if (hostMenuElement) {
            hostMenuElement.remove();
            hostMenuElement = null;
        }
    };

    const renderMockHostMenuItems = (items, isSubmenu) => {
        const container = documentObject.createElement("div");
        container.setAttribute(
            isSubmenu ? "data-sf-context-submenu" : "data-sf-context-menu",
            "true"
        );
        container.setAttribute("data-mock-host-context-menu", "true");
        container.setAttribute("role", "menu");
        for (const item of items) {
            if (!item || typeof item !== "object") {
                continue;
            }
            if (item.type === "separator") {
                const sep = documentObject.createElement("div");
                sep.setAttribute("role", "separator");
                container.appendChild(sep);
                continue;
            }
            const btn = documentObject.createElement("button");
            btn.type = "button";
            btn.className = "sf-context-menu-item";
            btn.setAttribute("role", typeof item.checked === "boolean" ? "menuitemcheckbox" : "menuitem");
            btn.disabled = Boolean(item.disabled);
            if (typeof item.actionId === "string" && item.actionId.length > 0) {
                btn.setAttribute("data-action-id", item.actionId);
            }
            if (typeof item.icon === "string" && item.icon.length > 0) {
                btn.setAttribute("data-icon", item.icon);
            }
            if (typeof item.shortLabel === "string" && item.shortLabel.length > 0) {
                btn.setAttribute("data-short-label", item.shortLabel);
            }
            const labelSpan = documentObject.createElement("span");
            labelSpan.className = "sf-context-menu-label";
            labelSpan.textContent = String(item.label ?? "");
            btn.appendChild(labelSpan);
            btn.addEventListener("click", (event) => {
                event.preventDefault?.();
                event.stopPropagation?.();
                if (item.disabled) {
                    return;
                }
                if (!isSubmenu && Array.isArray(item.children) && item.children.length > 0) {
                    closeHostSubmenu();
                    hostSubmenuElement = renderMockHostMenuItems(item.children, true);
                    documentObject.body.appendChild(hostSubmenuElement);
                    return;
                }
                closeHostContextMenu();
                item.onSelect?.();
            });
            container.appendChild(btn);
        }
        return container;
    };
    const statusHistory = [];
    const logEntries = [];
    const movedFiles = [];
    const movedFolders = [];
    const copiedFolders = [];
    const copiedVaultFiles = [];
    const deletedVaultFiles = [];
    const deletedFolders = [];
    const renamedFolders = [];
    const createdFolders = [];
    const createdRawTextFiles = [];
    const deletedDocuments = [];
    const revealedFiles = [];
    const openedExternally = [];
    const openedVaultFileCalls = [];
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
    let nextTransferSessionNumber = 1;
    /** @type {Map<string, any>} */
    const mountedWindows = new Map();
    /** @type {string | null} */
    let activeWindowId = null;
    /** @type {any} */
    let activeTransferSession = null;
    let activeSettingsCleanup = null;
    const getActiveWindowRecord = (targetWindowId = null) => {
        if (typeof targetWindowId === "string" && mountedWindows.has(targetWindowId)) {
            return mountedWindows.get(targetWindowId);
        }
        return activeWindowId !== null ? (mountedWindows.get(activeWindowId) ?? null) : null;
    };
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

    const defaultApprovedHostPermissions = options.systemFs
        ? ["clipboard:read", "clipboard:write", "os:launch", "system_fs:read", "system_fs:trash", "system_fs:write"]
        : ["clipboard:read", "clipboard:write"];
    const pluginDescriptor = {
        active: true,
        approvedHostPermissions: Array.isArray(options.approvedHostPermissions)
            ? [...options.approvedHostPermissions]
            : defaultApprovedHostPermissions,
        enabled: true,
        id: "stratomicon-files",
        name: "Files",
        origin: "external",
        permissions: [
            "clipboard:read",
            "clipboard:write",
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
        version: "0.10.0",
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

    const unmountSingleWindow = (targetWindowId) => {
        const closing = mountedWindows.get(targetWindowId);
        if (!closing) {
            return false;
        }
        mountedWindows.delete(targetWindowId);
        if (activeWindowId === targetWindowId) {
            const remainingIds = [...mountedWindows.keys()];
            activeWindowId = remainingIds.length > 0 ? remainingIds[remainingIds.length - 1] : null;
        }
        closing.abortController.abort();
        runCleanup(closing.mountCleanup);
        for (const cleanup of closing.drawerCleanups) {
            runCleanup(cleanup);
        }
        closing.drawerCleanups.length = 0;
        closing.clipboardTargets.length = 0;
        closing.dropTargets.length = 0;
        closing.windowContainer.remove();
        closing.drawerHosts.left.remove();
        closing.drawerHosts.right.remove();
        closing.drawerHosts.bottom.remove();
        if (mountedWindows.size === 0) {
            registered.drawers.left.length = 0;
            registered.drawers.right.length = 0;
            registered.drawers.bottom.length = 0;
        }
        return true;
    };

    const unmountWindow = (targetWindowId = null) => {
        if (typeof targetWindowId === "string" && targetWindowId.length > 0) {
            unmountSingleWindow(targetWindowId);
            return;
        }
        for (const windowId of [...mountedWindows.keys()]) {
            unmountSingleWindow(windowId);
        }
    };

    const resolveRequestedEffect = (allowedEffects, ctrlKey) => {
        const allowed = Array.isArray(allowedEffects) && allowedEffects.length > 0 ? allowedEffects : ["move"];
        if (ctrlKey && allowed.includes("copy")) {
            return "copy";
        }
        return allowed.includes("move") ? "move" : allowed[0];
    };

    const normalizeMockEvaluation = (raw, allowedEffects, requestedEffect) => {
        if (raw === true) {
            return { accepted: true, effect: requestedEffect, label: null };
        }
        if (raw && typeof raw === "object" && raw.accepted) {
            const effect =
                raw.effect === "copy" || raw.effect === "move"
                    ? raw.effect
                    : requestedEffect;
            return {
                accepted: allowedEffects.includes(effect),
                effect: allowedEffects.includes(effect) ? effect : "none",
                label: typeof raw.label === "string" ? raw.label : null,
            };
        }
        return { accepted: false, effect: "none", label: null };
    };

    const findMatchingDropTarget = (windowRecord, offeredTypes) => {
        if (!windowRecord || !Array.isArray(offeredTypes) || offeredTypes.length === 0) {
            return null;
        }
        for (const target of windowRecord.dropTargets) {
            if (Array.isArray(target.accepts) && offeredTypes.some((type) => target.accepts.includes(type))) {
                return target;
            }
        }
        return null;
    };

    const buildMockOffer = (session, targetWindowId, coords = {}) => {
        const localX = Number.isFinite(coords.localX) ? coords.localX : 10;
        const localY = Number.isFinite(coords.localY) ? coords.localY : 10;
        const allowedEffects = Array.isArray(session.spec.allowedEffects)
            ? session.spec.allowedEffects
            : ["move"];
        const requestedEffect = resolveRequestedEffect(allowedEffects, Boolean(coords.ctrlKey));
        const isSamePlugin = session.sourcePluginId === pluginDescriptor.id;
        const isSameWindow = session.sourceWindowId === targetWindowId;
        return Object.freeze({
            allowedEffects,
            clientX: localX,
            clientY: localY,
            hints: session.spec.hints ?? {},
            isSamePlugin,
            isSameWindow,
            itemCount: Number.isInteger(session.spec.itemCount) ? session.spec.itemCount : 1,
            localX,
            localY,
            requestedEffect,
            ...(isSamePlugin && session.spec.samePluginMeta !== undefined
                ? { samePluginMeta: session.spec.samePluginMeta }
                : {}),
            sessionId: session.sessionId,
            sourcePluginId: session.sourcePluginId,
            sourceWindowId: session.sourceWindowId,
            types: [...(session.spec.types ?? [])],
        });
    };

    const leaveTransferTarget = (targetWindowId = null) => {
        const windowId = targetWindowId ?? activeTransferSession?.hoveredWindowId ?? null;
        if (!windowId) {
            return;
        }
        const windowRecord = mountedWindows.get(windowId);
        if (windowRecord) {
            for (const target of windowRecord.dropTargets) {
                target.onDragLeave?.();
            }
        }
        if (activeTransferSession && activeTransferSession.hoveredWindowId === windowId) {
            activeTransferSession.hoveredWindowId = null;
        }
    };

    const cancelTransfer = () => {
        if (!activeTransferSession) {
            return null;
        }
        const session = activeTransferSession;
        leaveTransferTarget(session.hoveredWindowId);
        activeTransferSession = null;
        const result = Object.freeze({
            accepted: false,
            cancelled: true,
            effect: "none",
            targetWindowId: null,
        });
        session.resolve(result);
        return result;
    };

    const hoverTransfer = (targetWindowId, coords = {}) => {
        if (!activeTransferSession) {
            throw new Error("No active mock transfer drag session.");
        }
        const session = activeTransferSession;
        const windowRecord = mountedWindows.get(targetWindowId);
        if (session.hoveredWindowId && session.hoveredWindowId !== targetWindowId) {
            leaveTransferTarget(session.hoveredWindowId);
        }
        session.hoveredWindowId = targetWindowId;
        const target = findMatchingDropTarget(windowRecord, session.spec.types);
        if (!target) {
            return { accepted: false, effect: "none", label: null };
        }
        const offer = buildMockOffer(session, targetWindowId, coords);
        const raw = target.onDragOver(offer);
        return normalizeMockEvaluation(raw, offer.allowedEffects, offer.requestedEffect);
    };

    const dropTransfer = async (targetWindowId, coords = {}) => {
        if (!activeTransferSession) {
            throw new Error("No active mock transfer drag session.");
        }
        const session = activeTransferSession;
        const windowRecord = mountedWindows.get(targetWindowId);
        const target = findMatchingDropTarget(windowRecord, session.spec.types);
        let settledResult = Object.freeze({
            accepted: false,
            cancelled: false,
            effect: "none",
            targetWindowId: null,
        });
        if (target) {
            const offer = buildMockOffer(session, targetWindowId, coords);
            const evaluation = normalizeMockEvaluation(
                target.onDragOver(offer),
                offer.allowedEffects,
                offer.requestedEffect
            );
            if (evaluation.accepted) {
                const transferPayload = Object.freeze({
                    ...offer,
                    effect: evaluation.effect,
                    payload: session.spec.payload,
                });
                const commitResult = await target.onDrop(transferPayload);
                if (commitResult && commitResult.accepted) {
                    settledResult = Object.freeze({
                        accepted: true,
                        cancelled: false,
                        effect: commitResult.effect === "copy" ? "copy" : evaluation.effect,
                        targetWindowId,
                    });
                }
            }
        }
        leaveTransferTarget(session.hoveredWindowId);
        activeTransferSession = null;
        session.resolve(settledResult);
        return settledResult;
    };

    const dispatchExternalTransferHover = (targetWindowId, offerOverrides = {}) => {
        const windowRecord = getActiveWindowRecord(targetWindowId);
        const types = Array.isArray(offerOverrides.types)
            ? offerOverrides.types
            : ["stratomicon/vault-files"];
        const target = findMatchingDropTarget(windowRecord, types);
        if (!target) {
            return { accepted: false, effect: "none", label: null };
        }
        const allowedEffects = Array.isArray(offerOverrides.allowedEffects)
            ? offerOverrides.allowedEffects
            : ["move"];
        const requestedEffect =
            offerOverrides.requestedEffect ??
            resolveRequestedEffect(allowedEffects, Boolean(offerOverrides.ctrlKey));
        const offer = Object.freeze({
            allowedEffects,
            clientX: offerOverrides.localX ?? 10,
            clientY: offerOverrides.localY ?? 10,
            hints: offerOverrides.hints ?? { kinds: ["file"] },
            isSamePlugin: Boolean(offerOverrides.isSamePlugin),
            isSameWindow: Boolean(offerOverrides.isSameWindow),
            itemCount: offerOverrides.itemCount ?? 1,
            localX: offerOverrides.localX ?? 10,
            localY: offerOverrides.localY ?? 10,
            requestedEffect,
            sessionId: offerOverrides.sessionId ?? `ext-session-${nextTransferSessionNumber++}`,
            sourcePluginId: offerOverrides.sourcePluginId ?? "app-docs",
            sourceWindowId: offerOverrides.sourceWindowId ?? "win-app-docs-1",
            types,
        });
        return normalizeMockEvaluation(target.onDragOver(offer), allowedEffects, requestedEffect);
    };

    const dispatchExternalTransferDrop = async (targetWindowId, transferOverrides = {}) => {
        const windowRecord = getActiveWindowRecord(targetWindowId);
        const types = Array.isArray(transferOverrides.types)
            ? transferOverrides.types
            : ["stratomicon/vault-files"];
        const target = findMatchingDropTarget(windowRecord, types);
        if (!target) {
            return { accepted: false, effect: "none" };
        }
        const allowedEffects = Array.isArray(transferOverrides.allowedEffects)
            ? transferOverrides.allowedEffects
            : ["move"];
        const requestedEffect =
            transferOverrides.requestedEffect ??
            resolveRequestedEffect(allowedEffects, Boolean(transferOverrides.ctrlKey));
        const offer = Object.freeze({
            allowedEffects,
            clientX: transferOverrides.localX ?? 10,
            clientY: transferOverrides.localY ?? 10,
            hints: transferOverrides.hints ?? { kinds: ["file"] },
            isSamePlugin: Boolean(transferOverrides.isSamePlugin),
            isSameWindow: Boolean(transferOverrides.isSameWindow),
            itemCount: transferOverrides.itemCount ?? 1,
            localX: transferOverrides.localX ?? 10,
            localY: transferOverrides.localY ?? 10,
            requestedEffect,
            sessionId: transferOverrides.sessionId ?? `ext-session-${nextTransferSessionNumber++}`,
            sourcePluginId: transferOverrides.sourcePluginId ?? "app-docs",
            sourceWindowId: transferOverrides.sourceWindowId ?? "win-app-docs-1",
            types,
        });
        const evaluation = normalizeMockEvaluation(target.onDragOver(offer), allowedEffects, requestedEffect);
        if (!evaluation.accepted) {
            return { accepted: false, effect: "none" };
        }
        return target.onDrop(
            Object.freeze({
                ...offer,
                effect: transferOverrides.effect ?? evaluation.effect,
                payload: transferOverrides.payload ?? { entries: [] },
            })
        );
    };

    const mountWindow = (mountOptions = {}) => {
        const typeSpec =
            registered.windowTypes.find((entry) => entry.id === (mountOptions.slotId ?? "files-browser")) ??
            registered.windowTypes[0] ??
            null;
        if (!typeSpec) {
            throw new Error("No registered window type found for mock mountWindow().");
        }
        if (mountOptions.replace === true) {
            unmountWindow();
        }
        let windowId = mountOptions.windowId ?? null;
        if (!windowId) {
            do {
                windowId = `win-${nextWindowNumber++}`;
            } while (mountedWindows.has(windowId));
        }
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
        const clipboardTargets = [];
        const dropTargets = [];
        const externalDropHandlers = new Set();
        const captureCloseHandlers = new Set();
        const beforeCloseGuards = new Set();
        const headerState = {
            actions: [],
            badge: null,
            dirty: false,
            icon: typeSpec.icon ?? "folder",
            subtitle: null,
            title: typeSpec.title ?? "Files",
        };
        const drawerOpenState = {
            bottom: Boolean(mountOptions.initialDrawerState?.bottomOpen),
            left: mountOptions.initialDrawerState?.leftOpen ?? true,
            right: mountOptions.initialDrawerState?.rightOpen ?? true,
        };
        const activatedDrawerViews = [];

        const windowShell = Object.freeze({
            activateDrawerView(side, viewId) {
                activatedDrawerViews.push({ side, viewId });
            },
            async close() {
                return unmountSingleWindow(windowId);
            },
            async focus() {
                if (mountedWindows.has(windowId)) {
                    activeWindowId = windowId;
                    return true;
                }
                return false;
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
            registerClipboardTarget(spec) {
                clipboardTargets.push(spec);
                return () => {
                    const index = clipboardTargets.indexOf(spec);
                    if (index >= 0) {
                        clipboardTargets.splice(index, 1);
                    }
                };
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
            registerDropTarget(spec) {
                dropTargets.push(spec);
                return () => {
                    const index = dropTargets.indexOf(spec);
                    if (index >= 0) {
                        dropTargets.splice(index, 1);
                    }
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
            startDrag(pointerEvent, spec) {
                if (activeTransferSession) {
                    cancelTransfer();
                }
                return new Promise((resolve) => {
                    activeTransferSession = {
                        hoveredWindowId: null,
                        pointerEvent,
                        resolve,
                        sessionId: `transfer-${nextTransferSessionNumber++}`,
                        sourcePluginId: pluginDescriptor.id,
                        sourceWindowId: windowId,
                        spec,
                    };
                });
            },
        });

        const windowRecord = {
            abortController,
            activatedDrawerViews,
            beforeCloseGuards,
            captureCloseHandlers,
            clipboardTargets,
            drawerCleanups,
            drawerHosts,
            drawerOpenState,
            dropTargets,
            externalDropHandlers,
            headerState,
            mountCleanup: null,
            windowContainer,
            windowId,
            windowShell,
        };
        mountedWindows.set(windowId, windowRecord);
        activeWindowId = windowId;

        try {
            windowRecord.mountCleanup =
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
        } catch (error) {
            unmountSingleWindow(windowId);
            throw error;
        }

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
            clipboardTargets,
            close: () => unmountSingleWindow(windowId),
            drawerHosts,
            dropTargets,
            getPaneRoot: () => windowContainer.querySelector('[data-sf-pane="main"]'),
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

    let clipboardRevision = 0;
    /** @type {any} */
    let activeClipboardRecord = null;
    const hasApprovedHostPermission = (permission) =>
        pluginDescriptor.permissions.includes(permission) &&
        pluginDescriptor.approvedHostPermissions.includes(permission);
    const buildEmptyClipboardInfo = () =>
        Object.freeze({
            createdAtMs: 0,
            effect: "copy",
            hasContent: false,
            hints: Object.freeze({}),
            id: null,
            itemCount: 0,
            preview: Object.freeze({ count: 0, icon: null, label: "" }),
            revision: clipboardRevision,
            sourceOrigin: "internal",
            sourcePluginId: null,
            sourceWindowId: null,
            types: Object.freeze([]),
        });
    const toClipboardInfo = (record) =>
        record
            ? Object.freeze({
                  createdAtMs: record.createdAtMs,
                  effect: record.effect,
                  hasContent: record.types.length > 0,
                  hints: Object.freeze({ ...(record.hints ?? {}) }),
                  id: record.id,
                  itemCount: record.itemCount,
                  preview: Object.freeze({ ...(record.preview ?? { count: 0, icon: null, label: "" }) }),
                  revision: record.revision,
                  sourceOrigin: record.sourceOrigin,
                  sourcePluginId: record.sourcePluginId,
                  sourceWindowId: record.sourceWindowId,
                  types: Object.freeze([...record.types]),
              })
            : buildEmptyClipboardInfo();
    const toClipboardPayload = (record, requestingPluginId) => {
        if (!record) {
            return null;
        }
        const primaryType = record.types[0] ?? null;
        return Object.freeze({
            dataByType: Object.freeze({ ...record.dataByType }),
            effect: record.effect,
            hints: Object.freeze({ ...(record.hints ?? {}) }),
            id: record.id,
            itemCount: record.itemCount,
            payload: primaryType !== null ? record.dataByType[primaryType] ?? null : null,
            preview: Object.freeze({ ...(record.preview ?? { count: 0, icon: null, label: "" }) }),
            revision: record.revision,
            samePluginMeta:
                requestingPluginId !== null && record.sourcePluginId === requestingPluginId
                    ? record.samePluginMeta ?? null
                    : null,
            sourceOrigin: record.sourceOrigin,
            sourcePluginId: record.sourcePluginId,
            sourceWindowId: record.sourceWindowId,
            text: record.text ?? null,
            types: Object.freeze([...record.types]),
        });
    };
    const emitClipboardChanged = () => {
        if (hasApprovedHostPermission("clipboard:read")) {
            emitEvent("clipboard:changed", toClipboardInfo(activeClipboardRecord));
        }
    };
    const writeHostClipboardRecord = (spec, meta = {}) => {
        clipboardRevision += 1;
        const dataByType =
            spec?.dataByType && typeof spec.dataByType === "object" ? { ...spec.dataByType } : {};
        const types = Array.isArray(spec?.types)
            ? [...spec.types]
            : Object.keys(dataByType);
        if (types.length === 0) {
            return null;
        }
        if (spec?.payload !== undefined && !Object.hasOwn(dataByType, types[0])) {
            dataByType[types[0]] = spec.payload;
        }
        const sysEntries = Array.isArray(dataByType["stratomicon/system-fs-entries"]?.entries)
            ? dataByType["stratomicon/system-fs-entries"].entries
            : null;
        const vaultEntries = Array.isArray(dataByType["stratomicon/vault-files"]?.entries)
            ? dataByType["stratomicon/vault-files"].entries
            : null;
        const derivedHints = {};
        if (sysEntries) {
            derivedHints.hasDirectories = sysEntries.some((entry) => Boolean(entry?.isDir));
            derivedHints.itemCount = sysEntries.length;
        }
        if (vaultEntries) {
            derivedHints.hasFolders = vaultEntries.some((entry) => Boolean(entry?.isDir));
            derivedHints.itemCount = vaultEntries.length;
        }
        const hints = { ...derivedHints, ...(spec?.hints ?? {}) };
        const text =
            typeof dataByType["text/plain"] === "string"
                ? dataByType["text/plain"]
                : typeof spec?.text === "string"
                  ? spec.text
                  : typeof spec?.osText === "string"
                    ? spec.osText
                    : null;
        if (text !== null) {
            copiedClipboard.push(text);
        }
        activeClipboardRecord = {
            createdAtMs: Date.now(),
            dataByType,
            effect: spec?.effect === "cut" ? "cut" : "copy",
            hints,
            id: `clip-${clipboardRevision}`,
            itemCount: Number.isInteger(spec?.itemCount)
                ? spec.itemCount
                : sysEntries?.length ?? vaultEntries?.length ?? 1,
            preview: spec?.preview ?? { count: 1, icon: null, label: "Item" },
            revision: clipboardRevision,
            samePluginMeta: spec?.samePluginMeta ?? null,
            sourceOrigin: meta.sourceOrigin === "os" ? "os" : "internal",
            sourcePluginId: meta.sourcePluginId !== undefined ? meta.sourcePluginId : pluginDescriptor.id,
            sourceWindowId: meta.sourceWindowId !== undefined ? meta.sourceWindowId : activeWindowId,
            text,
            types,
        };
        emitClipboardChanged();
        return toClipboardInfo(activeClipboardRecord);
    };
    const consumeHostClipboardCut = (consumedByPluginId = pluginDescriptor.id, expectedItemId = null) => {
        if (!activeClipboardRecord || activeClipboardRecord.effect !== "cut") {
            return false;
        }
        if (expectedItemId !== null && expectedItemId !== undefined && activeClipboardRecord.id !== expectedItemId) {
            return false;
        }
        const consumed = activeClipboardRecord;
        activeClipboardRecord = null;
        clipboardRevision += 1;
        if (
            consumed.sourcePluginId === pluginDescriptor.id &&
            (hasApprovedHostPermission("clipboard:write") || hasApprovedHostPermission("clipboard:read"))
        ) {
            emitEvent(
                "clipboard:consumed",
                Object.freeze({
                    consumedByPluginId,
                    id: consumed.id,
                    revision: consumed.revision,
                    samePluginMeta: consumed.samePluginMeta,
                    sourcePluginId: consumed.sourcePluginId,
                    sourceWindowId: consumed.sourceWindowId,
                    types: Object.freeze([...consumed.types]),
                })
            );
        }
        emitClipboardChanged();
        return true;
    };
    const dispatchClipboardCopy = async (mode = "copy", targetWindowId = null) => {
        const win = getActiveWindowRecord(targetWindowId);
        if (!win || !hasApprovedHostPermission("clipboard:write")) {
            return false;
        }
        const ordered = [...win.clipboardTargets].sort((left, right) => (right.priority ?? 100) - (left.priority ?? 100));
        for (const target of ordered) {
            const fn = mode === "cut" ? target.onCut : target.onCopy;
            if (typeof fn !== "function") {
                continue;
            }
            const spec = await fn();
            if (spec === true) {
                return true;
            }
            if (spec && typeof spec === "object") {
                return (
                    writeHostClipboardRecord(
                        { ...spec, effect: mode },
                        { sourcePluginId: pluginDescriptor.id, sourceWindowId: win.windowId }
                    ) !== null
                );
            }
        }
        return false;
    };
    const dispatchClipboardPaste = async (surfaceContext = {}, targetWindowId = null) => {
        const win = getActiveWindowRecord(targetWindowId);
        if (!win || !activeClipboardRecord || !hasApprovedHostPermission("clipboard:read")) {
            return Object.freeze({ accepted: false, consumeCut: false, effect: "none", message: null });
        }
        const info = toClipboardInfo(activeClipboardRecord);
        const ordered = [...win.clipboardTargets].sort((left, right) => (right.priority ?? 100) - (left.priority ?? 100));
        for (const target of ordered) {
            if (typeof target.onPaste !== "function") {
                continue;
            }
            if (
                Array.isArray(target.accepts) &&
                target.accepts.length > 0 &&
                !target.accepts.some((type) => info.types.includes(type))
            ) {
                continue;
            }
            if (typeof target.onProbe === "function" && !(await target.onProbe(info, surfaceContext))) {
                continue;
            }
            const payload = toClipboardPayload(activeClipboardRecord, pluginDescriptor.id);
            const raw = await target.onPaste(payload, surfaceContext);
            const accepted = raw === true || Boolean(raw && typeof raw === "object" && raw.accepted);
            if (accepted) {
                const consumeCut =
                    raw && typeof raw === "object" && "consumeCut" in raw
                        ? Boolean(raw.consumeCut)
                        : payload.effect === "cut";
                if (consumeCut) {
                    consumeHostClipboardCut(pluginDescriptor.id, payload.id);
                }
                return Object.freeze({
                    accepted: true,
                    consumeCut,
                    effect: payload.effect,
                    message: typeof raw?.message === "string" ? raw.message : null,
                });
            }
        }
        return Object.freeze({ accepted: false, consumeCut: false, effect: "none", message: null });
    };
    const permissionError = (permission, methodName) =>
        Object.assign(
            new Error(`Plugin ${pluginDescriptor.id} lacks declared and approved host permission ${permission} for ${methodName}.`),
            { code: "permission_denied" }
        );
    const clipboardApi = Object.freeze({
        async clear() {
            if (!hasApprovedHostPermission("clipboard:write")) {
                throw permissionError("clipboard:write", "shell.clipboard.clear");
            }
            if (!activeClipboardRecord) {
                return false;
            }
            activeClipboardRecord = null;
            clipboardRevision += 1;
            emitClipboardChanged();
            return true;
        },
        async consumeCut(expectedItemId = null) {
            if (!hasApprovedHostPermission("clipboard:read")) {
                throw permissionError("clipboard:read", "shell.clipboard.consumeCut");
            }
            return consumeHostClipboardCut(pluginDescriptor.id, expectedItemId);
        },
        async executeAction() {
            return Object.freeze({ accepted: false, consumeCut: false, effect: "none", message: null });
        },
        getInfo() {
            if (!hasApprovedHostPermission("clipboard:read")) {
                return buildEmptyClipboardInfo();
            }
            return toClipboardInfo(activeClipboardRecord);
        },
        async paste(surfaceContext = {}) {
            if (!hasApprovedHostPermission("clipboard:read")) {
                throw permissionError("clipboard:read", "shell.clipboard.paste");
            }
            return dispatchClipboardPaste(surfaceContext, activeWindowId);
        },
        async read() {
            if (!hasApprovedHostPermission("clipboard:read")) {
                throw permissionError("clipboard:read", "shell.clipboard.read");
            }
            return toClipboardPayload(activeClipboardRecord, pluginDescriptor.id);
        },
        registerAction() {
            return () => {};
        },
        async resolvePasteMenu() {
            if (!hasApprovedHostPermission("clipboard:read")) {
                throw permissionError("clipboard:read", "shell.clipboard.resolvePasteMenu");
            }
            return Object.freeze([]);
        },
        async syncFromOs() {
            if (!hasApprovedHostPermission("clipboard:read")) {
                throw permissionError("clipboard:read", "shell.clipboard.syncFromOs");
            }
            return toClipboardInfo(activeClipboardRecord);
        },
        async write(spec) {
            if (!hasApprovedHostPermission("clipboard:write")) {
                throw permissionError("clipboard:write", "shell.clipboard.write");
            }
            return writeHostClipboardRecord(spec, {
                sourceOrigin: "internal",
                sourcePluginId: pluginDescriptor.id,
                sourceWindowId: activeWindowId,
            });
        },
    });

    const shell = {
        ...(options.disableHostClipboard ? {} : { clipboard: clipboardApi }),
        async closeSettings() {
            settingsClosedCount += 1;
            return true;
        },
        async closeWindow(windowId) {
            return unmountSingleWindow(windowId);
        },
        async copyText(text) {
            if (!options.disableHostClipboard && !hasApprovedHostPermission("clipboard:write")) {
                throw permissionError("clipboard:write", "shell.copyText");
            }
            const stringText = String(text ?? "");
            copiedClipboard.push(stringText);
            if (!options.disableHostClipboard) {
                clipboardRevision += 1;
                activeClipboardRecord =
                    stringText.length > 0
                        ? {
                              createdAtMs: Date.now(),
                              dataByType: { "text/plain": stringText },
                              effect: "copy",
                              hints: { textLength: stringText.length },
                              id: `clip-${clipboardRevision}`,
                              itemCount: 1,
                              preview: { count: 1, icon: "file-text", label: stringText.slice(0, 48) },
                              revision: clipboardRevision,
                              samePluginMeta: null,
                              sourceOrigin: "internal",
                              sourcePluginId: pluginDescriptor.id,
                              sourceWindowId: activeWindowId,
                              text: stringText,
                              types: ["text/plain"],
                          }
                        : null;
                emitClipboardChanged();
            }
            return true;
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
        async focusWindow(windowId) {
            focusedWindows.push(windowId);
            if (typeof windowId === "string" && mountedWindows.has(windowId)) {
                activeWindowId = windowId;
            }
            return true;
        },
        async getFocusedWindowId() {
            return activeWindowId;
        },
        async getOpenWindows() {
            return [...mountedWindows.values()].map((win) => ({
                dirty: win.headerState.dirty,
                icon: win.headerState.icon,
                pluginId: pluginDescriptor.id,
                title: win.headerState.title,
                typeId: `${pluginDescriptor.id}:files-browser`,
                windowId: win.windowId,
                workspaceId: 1,
            }));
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
        isContextMenuOpen() {
            return hostMenuElement !== null;
        },
        isModalOpen() {
            return modalOpen;
        },
        isNodeInContextMenu(node) {
            if (!node) {
                return false;
            }
            return Boolean(
                (hostMenuElement && (hostMenuElement === node || hostMenuElement.contains?.(node))) ||
                    (hostSubmenuElement && (hostSubmenuElement === node || hostSubmenuElement.contains?.(node)))
            );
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
        openContextMenu(spec) {
            closeHostContextMenu();
            if (!spec || typeof spec !== "object") {
                return Promise.resolve(false);
            }
            const items = Array.isArray(spec.items) ? spec.items : [];
            if (items.length === 0) {
                return Promise.resolve(true);
            }
            openedContextMenus.push(spec);
            hostMenuElement = renderMockHostMenuItems(items, false);
            const leftPx =
                typeof spec.clientX === "number" && Number.isFinite(spec.clientX) ? Math.round(spec.clientX) : 0;
            const topPx =
                typeof spec.clientY === "number" && Number.isFinite(spec.clientY) ? Math.round(spec.clientY) : 0;
            hostMenuElement.style.left = `${leftPx}px`;
            hostMenuElement.style.top = `${topPx}px`;
            documentObject.body.appendChild(hostMenuElement);
            hostMenuAbort = new AbortController();
            const menuSignal = hostMenuAbort.signal;
            documentObject.addEventListener(
                "keydown",
                (event) => {
                    if (event?.key === "Escape") {
                        event.preventDefault?.();
                        event.stopPropagation?.();
                        if (hostSubmenuElement) {
                            closeHostSubmenu();
                        } else {
                            closeHostContextMenu();
                        }
                    }
                },
                { capture: true, signal: menuSignal }
            );
            documentObject.addEventListener(
                "pointerdown",
                (event) => {
                    const target = event?.target ?? null;
                    if (!shell.isNodeInContextMenu(target)) {
                        closeHostContextMenu();
                    }
                },
                { capture: true, signal: menuSignal }
            );
            return Promise.resolve(true);
        },
        async openSettings() {
            return true;
        },
        async openVaultFile(relativePath, openOptions) {
            openedVaultFiles.push(relativePath);
            openedVaultFileCalls.push({ openOptions, relativePath });
            return true;
        },
        registerAction(spec) {
            registered.actions.push(spec);
            return () => {
                const index = registered.actions.indexOf(spec);
                if (index >= 0) {
                    registered.actions.splice(index, 1);
                }
            };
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
    if (options.disableOpenContextMenu) {
        delete shell.openContextMenu;
        delete shell.isContextMenuOpen;
        delete shell.isNodeInContextMenu;
    }
    if (options.disableRegisterAction) {
        delete shell.registerAction;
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
    if (options.enableVaultFilesV3) {
        filesApi.copyFolder = async (sourceRelativePath, targetRelativePath) => {
            copiedFolders.push({ sourceRelativePath, targetRelativePath });
            const copiedFolderList = [targetRelativePath];
            for (const folder of [...currentFolders]) {
                if (folder.startsWith(`${sourceRelativePath}/`)) {
                    const nextFolder = `${targetRelativePath}${folder.slice(sourceRelativePath.length)}`;
                    copiedFolderList.push(nextFolder);
                }
            }
            for (const folder of copiedFolderList) {
                if (!currentFolders.includes(folder)) {
                    currentFolders.push(folder);
                }
            }
            const newFiles = [];
            for (const entry of [...currentFiles]) {
                if (entry.relativePath.startsWith(`${sourceRelativePath}/`)) {
                    const nextPath = `${targetRelativePath}${entry.relativePath.slice(sourceRelativePath.length)}`;
                    const content = vaultContents.get(entry.relativePath) ?? "";
                    vaultContents.set(nextPath, content);
                    newFiles.push({
                        ...entry,
                        fileName: nextPath.split("/").pop() ?? entry.fileName,
                        relativePath: nextPath,
                    });
                }
            }
            currentFiles.push(...newFiles);
            return {
                copiedFileCount: newFiles.length,
                folders: [...currentFolders],
                sourceRelativePath,
                targetRelativePath,
            };
        };
        filesApi.copyVaultFile = async (sourcePath, destinationPath) => {
            copiedVaultFiles.push({ destinationPath, sourcePath });
            const content = vaultContents.get(sourcePath) ?? "";
            vaultContents.set(destinationPath, content);
            const existing = currentFiles.find((entry) => entry.relativePath === destinationPath);
            if (!existing) {
                currentFiles.push({
                    documentId: null,
                    fileName: destinationPath.split("/").pop() ?? destinationPath,
                    isNom: destinationPath.endsWith(".nom"),
                    relativePath: destinationPath,
                    sizeBytes: Buffer.byteLength(content, "utf8"),
                });
            }
            return {
                fileName: destinationPath.split("/").pop() ?? destinationPath,
                isNom: destinationPath.endsWith(".nom"),
                newRelativePath: destinationPath,
                oldRelativePath: sourcePath,
                sizeBytes: Buffer.byteLength(content, "utf8"),
            };
        };
        filesApi.deleteFolder = async (relativePath) => {
            deletedFolders.push(relativePath);
            currentFolders = currentFolders.filter(
                (folder) => folder !== relativePath && !folder.startsWith(`${relativePath}/`)
            );
            currentFiles = currentFiles.filter((entry) => !entry.relativePath.startsWith(`${relativePath}/`));
            return { folders: [...currentFolders] };
        };
        filesApi.deleteVaultFile = async (relativePath) => {
            deletedVaultFiles.push(relativePath);
            vaultContents.delete(relativePath);
            currentFiles = currentFiles.filter((entry) => entry.relativePath !== relativePath);
            return {};
        };
        filesApi.moveFolder = async (oldRelativePath, newRelativePath) => {
            movedFolders.push({ newRelativePath, oldRelativePath });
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
        };
    }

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
        ...(options.globalObject ?? {}),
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
    if (options.previews) {
        contextObject.previews = options.previews;
    }
    if (options.systemFs) {
        contextObject.systemFs = options.systemFs;
    }
    if (options.thumbnails) {
        contextObject.thumbnails = options.thumbnails;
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
        cancelTransfer,
        captureCloseState(targetWindowId = null) {
            const win = getActiveWindowRecord(targetWindowId);
            if (!win) {
                return null;
            }
            let captured = null;
            for (const handler of win.captureCloseHandlers) {
                const next = handler();
                if (next !== undefined) {
                    captured = next;
                }
            }
            return captured;
        },
        closeContextMenu: closeHostContextMenu,
        configStore,
        consumeHostClipboardCut,
        context: contextObject,
        copiedClipboard,
        copiedFolders,
        copiedVaultFiles,
        createdFolders,
        createdRawTextFiles,
        deletedDocuments,
        deletedFolders,
        deletedVaultFiles,
        dispatchClipboardCopy,
        dispatchClipboardCut: (targetWindowId = null) => dispatchClipboardCopy("cut", targetWindowId),
        dispatchClipboardPaste,
        dispatchExternalTransferDrop,
        dispatchExternalTransferHover,
        dropTransfer,
        emitEvent,
        eventListeners,
        focusWindow(windowId) {
            if (mountedWindows.has(windowId)) {
                activeWindowId = windowId;
            }
        },
        focusedWindows,
        getActivatedDrawerViews: (targetWindowId = null) =>
            getActiveWindowRecord(targetWindowId)?.activatedDrawerViews ?? [],
        getActiveTransferDrag: () => activeTransferSession,
        getActiveWindow: () => getActiveWindowRecord(null),
        getContextMenuRoot: () => documentObject.body.querySelector('[data-sf-context-menu="true"]'),
        getDrawerHost: (side, targetWindowId = null) => getActiveWindowRecord(targetWindowId)?.drawerHosts?.[side] ?? null,
        getDrawerOpenState: (side, targetWindowId = null) =>
            getActiveWindowRecord(targetWindowId)?.drawerOpenState?.[side] ?? null,
        getHeaderState: (targetWindowId = null) => getActiveWindowRecord(targetWindowId)?.headerState ?? null,
        getHostClipboardInfo: () => toClipboardInfo(activeClipboardRecord),
        getHostStateDirtyCount: () => hostStateDirtyCount,
        getMountedWindows: () => [...mountedWindows.values()],
        getPaneRoot: (targetWindowId = null) =>
            getActiveWindowRecord(targetWindowId)?.windowContainer?.querySelector('[data-sf-pane="main"]') ?? null,
        getRegisteredStateProvider: () => registeredStateProvider,
        getSettingsClosedCount: () => settingsClosedCount,
        getStoredHostState: () => storedHostState,
        getWindowContainer: (targetWindowId = null) => getActiveWindowRecord(targetWindowId)?.windowContainer ?? null,
        hoverTransfer,
        leaveTransfer: leaveTransferTarget,
        logEntries,
        mountSettings,
        mountWindow,
        movedFiles,
        movedFolders,
        openedContextMenus,
        openedExternally,
        openedVaultFileCalls,
        openedVaultFiles,
        registered,
        renamedFolders,
        revealedFiles,
        savedRawTextFiles,
        setExternalClipboard(spec, meta = {}) {
            return writeHostClipboardRecord(spec, {
                sourceOrigin: meta.sourceOrigin ?? "internal",
                sourcePluginId: meta.sourcePluginId !== undefined ? meta.sourcePluginId : "app-docs",
                sourceWindowId: meta.sourceWindowId !== undefined ? meta.sourceWindowId : "win-app-docs-1",
            });
        },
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
        triggerExternalFileDrop(payload, targetWindowId = null) {
            const win = getActiveWindowRecord(targetWindowId);
            if (!win) {
                return;
            }
            for (const handler of win.externalDropHandlers) {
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
