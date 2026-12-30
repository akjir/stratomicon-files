// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Plugin-local ambient TypeScript declarations specific to `stratomicon-files`
 * (navigation location models, context-menu trigger capture, and drop-evaluation helpers).
 * Host and `context.ui` contracts live in `types/stratomicon-plugin-sdk.d.ts`.
 */

type ClipboardPayload = ClipboardReadResult;

interface ContextMenuTriggerInfo {
    altKey: boolean;
    buttons: number | null;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    source: "contextmenu" | "keyboard" | "pointer";
}

interface UiSerializedWindowNavigation {
    history: UiWorkspaceLocation[];
    historyIndex: number;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
    version: 1;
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

interface UiWindowNavigationState {
    defaultLocation: UiWorkspaceLocation;
    history: UiWorkspaceLocation[];
    historyIndex: number;
    historyStates: Array<unknown>;
    location: UiWorkspaceLocation;
    state: Record<string, unknown>;
}

interface UiWorkspaceLocation {
    data: Record<string, unknown> | null;
    icon: string | null;
    key: string;
    kind: string;
    title: string;
    tooltip: string;
}

interface UiWorkspaceLocationInput {
    data?: Record<string, unknown> | null;
    icon?: string | null;
    key: string;
    kind?: string;
    title?: string;
    tooltip?: string;
}

interface WindowDropCommitResult {
    accepted: boolean;
    effect?: WindowTransferEffect | "none";
}

interface WindowDropEvaluation {
    accepted: boolean;
    effect?: WindowTransferEffect | "none";
    label?: string | null;
}
