// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
    resolveStratomiconSdkTestHostPath,
    resolveStratomiconUiEntryPath,
} from "./helpers/stratomicon_ui.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = path.join(REPOSITORY_ROOT, "plugin.nom");
const RULESET_PATH = path.join(REPOSITORY_ROOT, "rulesets", "config.nom");
const EXPECTED_PLUGIN_VERSION = "0.22.0";
const EXPECTED_RULESET_SCHEMA_VERSION = "0.1.0";
const DEFAULT_NOMP_PATH = path.join(
    REPOSITORY_ROOT,
    "dist",
    "plugins",
    `stratomicon-files-${EXPECTED_PLUGIN_VERSION}.nomp`
);
const HASH_DOMAIN = Buffer.from("stratomicon-plugin-sha256-v1\n", "utf8");
const EXPECTED_RUNTIME_FILES = [
    "plugin.nom",
    "rulesets/config.nom",
    "ui/adapters/fs_adapter.js",
    "ui/adapters/fs_adapter_capabilities.js",
    "ui/adapters/fs_adapter_outcome_helpers.js",
    "ui/adapters/fs_adapter_system_codec.js",
    "ui/adapters/fs_adapter_vault.js",
    "ui/adapters/fs_adapter_vault_bridge.js",
    "ui/adapters/fs_adapter_vault_ops.js",
    "ui/adapters/fs_adapter_vault_projection.js",
    "ui/domain/file_browser_config.js",
    "ui/domain/file_browser_constants.js",
    "ui/domain/file_browser_formatters.js",
    "ui/domain/file_browser_menu_policy.js",
    "ui/domain/file_browser_model.js",
    "ui/domain/file_browser_navigation_helpers.js",
    "ui/domain/file_browser_path_security.js",
    "ui/domain/file_browser_paths.js",
    "ui/domain/file_browser_shortcuts_catalog.js",
    "ui/domain/file_browser_sort.js",
    "ui/domain/file_browser_state.js",
    "ui/domain/file_browser_thumbnail_policy.js",
    "ui/domain/file_browser_transfer_codec.js",
    "ui/domain/file_browser_transfer_summary.js",
    "ui/domain/file_browser_ui_helpers.js",
    "ui/domain/file_browser_virtualizer.js",
    "ui/domain/file_browser_workspace.js",
    "ui/entries/files_settings_entry.js",
    "ui/entries/files_window_entry.js",
    "ui/ops/file_browser_batch_rename.js",
    "ui/ops/file_browser_batch_rename_plan.js",
    "ui/ops/file_browser_clipboard.js",
    "ui/ops/file_browser_inspector_loader.js",
    "ui/ops/file_browser_jobs.js",
    "ui/ops/file_browser_links.js",
    "ui/ops/file_browser_loader.js",
    "ui/ops/file_browser_ops.js",
    "ui/ops/file_browser_ops_helpers.js",
    "ui/ops/file_browser_ops_mutations.js",
    "ui/ops/file_browser_preview_cache.js",
    "ui/ops/file_browser_session.js",
    "ui/ops/file_browser_thumbnails.js",
    "ui/ops/file_browser_transfer.js",
    "ui/shell/file_browser_actions.js",
    "ui/shell/file_browser_commands.js",
    "ui/shell/file_browser_controller.js",
    "ui/shell/file_browser_interactions.js",
    "ui/shell/file_browser_menu_actions.js",
    "ui/shell/file_browser_menu_dispatch.js",
    "ui/shell/file_browser_navigation.js",
    "ui/shell/file_browser_settings_surface.js",
    "ui/shell/file_browser_shell_events.js",
    "ui/shell/file_browser_shell_surfaces.js",
    "ui/shell/file_browser_shortcuts.js",
    "ui/shell/file_browser_transfer_drag.js",
    "ui/shell/file_browser_transfer_hit_test.js",
    "ui/shell/file_browser_window_runtime.js",
    "ui/shell/file_browser_workspace_state.js",
    "ui/stratomicon-files.css",
    "ui/stratomicon-files.js",
    "ui/views/file_browser_batch_rename_modal.js",
    "ui/views/file_browser_chrome_view.js",
    "ui/views/file_browser_compress_dialog.js",
    "ui/views/file_browser_context_menu.js",
    "ui/views/file_browser_inspector_preview.js",
    "ui/views/file_browser_inspector_view.js",
    "ui/views/file_browser_menus.js",
    "ui/views/file_browser_pane_content.js",
    "ui/views/file_browser_pane_items.js",
    "ui/views/file_browser_pane_view.js",
    "ui/views/file_browser_pane_virtual_slice.js",
    "ui/views/file_browser_preview_modal.js",
    "ui/views/file_browser_settings_view.js",
    "ui/views/file_browser_thumbnail_bindings.js",
    "ui/views/file_icons.js",
];

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolvePythonExecutable() {
    const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
    for (const candidate of candidates) {
        try {
            execFileSync(candidate, ["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)"], {
                stdio: "ignore",
            });
            return candidate;
        } catch {
            // Try next candidate.
        }
    }
    throw new Error("Python 3.9+ executable not found");
}

function runPackPlugin(outputPath, extraEnv = {}) {
    const packScript = path.join(REPOSITORY_ROOT, "scripts", "pack-plugin.sh");
    const env = { ...process.env, ...extraEnv };
    const options = { cwd: REPOSITORY_ROOT, encoding: "utf8", env, stdio: "pipe" };
    if (process.platform === "win32") {
        const bashBin = process.env.STRATOMICON_BASH || "bash";
        execFileSync(bashBin, [packScript, outputPath], options);
        return;
    }
    execFileSync(packScript, [outputPath], options);
}

function parseZipArchive(archiveBuffer) {
    const eocdSignature = 0x06054b50;
    let eocdOffset = -1;
    const minSearch = Math.max(0, archiveBuffer.length - 65557);
    for (let offset = archiveBuffer.length - 22; offset >= minSearch; offset -= 1) {
        if (archiveBuffer.readUInt32LE(offset) === eocdSignature) {
            eocdOffset = offset;
            break;
        }
    }
    assert.ok(eocdOffset >= 0, "ZIP EOCD record must exist");

    const entryCount = archiveBuffer.readUInt16LE(eocdOffset + 10);
    const centralDirOffset = archiveBuffer.readUInt32LE(eocdOffset + 16);
    const entries = [];
    let cursor = centralDirOffset;

    for (let index = 0; index < entryCount; index += 1) {
        assert.equal(archiveBuffer.readUInt32LE(cursor), 0x02014b50, "Central directory signature");
        const versionMadeBy = archiveBuffer.readUInt16LE(cursor + 4);
        const flags = archiveBuffer.readUInt16LE(cursor + 8);
        const method = archiveBuffer.readUInt16LE(cursor + 10);
        const compressedSize = archiveBuffer.readUInt32LE(cursor + 20);
        const uncompressedSize = archiveBuffer.readUInt32LE(cursor + 24);
        const nameLength = archiveBuffer.readUInt16LE(cursor + 28);
        const extraLength = archiveBuffer.readUInt16LE(cursor + 30);
        const commentLength = archiveBuffer.readUInt16LE(cursor + 32);
        const externalAttr = archiveBuffer.readUInt32LE(cursor + 38);
        const localHeaderOffset = archiveBuffer.readUInt32LE(cursor + 42);
        const name = archiveBuffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");

        assert.equal(
            archiveBuffer.readUInt32LE(localHeaderOffset),
            0x04034b50,
            `Local header signature for ${name}`
        );
        const localNameLen = archiveBuffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = archiveBuffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const rawData = archiveBuffer.subarray(dataStart, dataStart + compressedSize);
        const payload = method === 0 ? rawData : zlib.inflateRawSync(rawData);
        assert.equal(payload.length, uncompressedSize, `Uncompressed length for ${name}`);

        entries.push({ externalAttr, flags, method, name, payload, versionMadeBy });
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

function computeCanonicalPackageSha256(entries) {
    const sorted = [...entries].sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0
    );
    const hasher = crypto.createHash("sha256");
    hasher.update(HASH_DOMAIN);
    for (const entry of sorted) {
        hasher.update(Buffer.from(entry.name, "utf8"));
        hasher.update(Buffer.from([0]));
        const lengthBuffer = Buffer.alloc(8);
        lengthBuffer.writeBigUInt64BE(BigInt(entry.payload.length), 0);
        hasher.update(lengthBuffer);
        hasher.update(entry.payload);
    }
    return hasher.digest("hex");
}

function collectDirectoryEntries(rootDir, prefix = "") {
    const collected = [];
    for (const dirent of fs.readdirSync(rootDir, { withFileTypes: true })) {
        const fullPath = path.join(rootDir, dirent.name);
        const relPath = prefix ? `${prefix}/${dirent.name}` : dirent.name;
        if (dirent.isDirectory()) {
            collected.push(...collectDirectoryEntries(fullPath, relPath));
        } else if (dirent.isFile()) {
            collected.push({ name: relPath, payload: fs.readFileSync(fullPath) });
        }
    }
    return collected;
}

test("plugin.nom conforms to STRAT-PLUGIN 0.5.0 external manifest invariants without WASM", () => {
    const rawBytes = fs.readFileSync(MANIFEST_PATH);
    assert.ok(rawBytes.length <= 256 * 1024, "plugin.nom must stay <= 256 KiB");
    const manifest = rawBytes.toString("utf8");

    assert.ok(manifest.startsWith("NOM 1.0.0\n"), "manifest must begin with NOM 1.0.0");
    assert.match(manifest, /plugin_spec\s+0\.5\.0/);
    assert.match(manifest, /\bid\s+stratomicon-files\b/);
    assert.match(manifest, /\bname\s+"Files"/);
    assert.match(manifest, new RegExp(`\\bversion\\s+${escapeRegExp(EXPECTED_PLUGIN_VERSION)}\\b`));
    assert.match(manifest, /\borigin\s+external\b/);
    assert.doesNotMatch(manifest, /Stratomicon\s+files/i);
    assert.match(manifest, /\bclipboard:read\b/);
    assert.match(manifest, /\bclipboard:write\b/);
    assert.match(manifest, /\bfile:read\b/);
    assert.match(manifest, /\bfile:write\b/);
    assert.match(manifest, /\bsettings:read\b/);
    assert.match(manifest, /\bsettings:write\b/);
    assert.match(manifest, /\bsystem_fs:read\b/);
    assert.match(manifest, /\bsystem_fs:write\b/);
    assert.match(manifest, /\bsystem_fs:trash\b/);
    assert.match(manifest, /\bos:launch\b/);
    assert.doesNotMatch(manifest, /\bconfig:read\b/);
    assert.doesNotMatch(manifest, /\bconfig:write\b/);
    assert.doesNotMatch(manifest, /\btier_policy\b/);
    assert.doesNotMatch(manifest, /\bsecrets:(?:read|write)\b/);
    assert.match(manifest, /\bstorage_bucket\s+device\b/);
    assert.doesNotMatch(manifest, /\brequired\s+true\b/);
    assert.doesNotMatch(manifest, /\bribbon_bottom\b/);
    assert.doesNotMatch(manifest, /\blog:read\b/);
    assert.doesNotMatch(manifest, /\blog:manage\b/);
    assert.doesNotMatch(manifest, /\bregion\s+(?:ribbon|viewport|left_panel|left_panel_footer|right_panel|bottom_panel|status_bar)\b/);
    assert.doesNotMatch(manifest, /\bwasm:execute\b/);
    assert.doesNotMatch(manifest, /^\s*wasm\s+/m);

    const windowBlock = manifest.match(/ui_slot\s+slot-window[\s\S]*?\}/);
    assert.ok(windowBlock, "window ui_slot block must exist");
    assert.match(windowBlock[0], /\bid\s+files-browser\b/);
    assert.match(windowBlock[0], /\bregion\s+window\b/);
    assert.match(windowBlock[0], /\btitle\s+"Files"/);
    assert.match(windowBlock[0], /\bicon\s+folder\b/);
    assert.match(windowBlock[0], /\bwindow_mode\s+multi\b/);
    assert.match(windowBlock[0], /\bplacement\s+top\b/);
    assert.match(windowBlock[0], /\bmin_width\s+360\b/);
    assert.match(windowBlock[0], /\bmin_height\s+260\b/);
    assert.match(windowBlock[0], /\bdefault\s+false\b/);
    assert.match(windowBlock[0], /\bentry\s+"ui\/entries\/files_window_entry\.js"/);

    const settingsBlock = manifest.match(/ui_slot\s+slot-settings[\s\S]*?\}/);
    assert.ok(settingsBlock, "settings ui_slot block must exist");
    assert.match(settingsBlock[0], /\bid\s+files-settings\b/);
    assert.match(settingsBlock[0], /\bregion\s+settings\b/);
    assert.match(settingsBlock[0], /\btitle\s+"Files"/);
    assert.match(settingsBlock[0], /\bentry\s+"ui\/entries\/files_settings_entry\.js"/);

    const linkHandlerBlock = manifest.match(/link_handler\s+lh-local-path[\s\S]*?\}/);
    assert.ok(linkHandlerBlock, "local_path link_handler block must exist");
    assert.match(linkHandlerBlock[0], /\btargets\s+local_path\b/);
    assert.match(linkHandlerBlock[0], /\bwindow_slot\s+files-browser\b/);
    assert.match(linkHandlerBlock[0], /\bpriority\s+100\b/);
});

test("rulesets/config.nom conforms to STRAT-RULESET 0.5.0 config schema framing", () => {
    const ruleset = fs.readFileSync(RULESET_PATH, "utf8");
    assert.ok(ruleset.startsWith("NOM 1.0.0\n"));
    assert.match(ruleset, /\bruleset_spec\s+0\.5\.0\b/);
    assert.match(
        ruleset,
        new RegExp(`\\bversion\\s+${escapeRegExp(EXPECTED_RULESET_SCHEMA_VERSION)}\\b`),
        "rulesets/config.nom keeps its independent schema version"
    );
    assert.match(ruleset, /\bnamespace\s+stratomicon-files\b/);
    assert.match(ruleset, /\bdirective\s+stratomicon-files::config\b/);
    assert.match(ruleset, /\bvalues\s+name\s+kind\s+newest\s+oldest\s+size\b/);
    assert.match(ruleset, /\bvalues\s+list\s+grid\b/);
    assert.doesNotMatch(ruleset, /\bvalues\s+list\s+grid\s+columns\b/);
    assert.match(ruleset, /\bmin_args\s+1\b/);
    assert.match(ruleset, /\bmax_args\s+64\b/);

    const sortDirectionBlock = ruleset.match(/field\s+sort-direction\s*\{[^{}]*arg\s+1\s*\{[^{}]*\}[^{}]*\}/);
    assert.ok(sortDirectionBlock, "sort_direction field block must exist");
    assert.match(sortDirectionBlock[0], /\bname\s+sort_direction\b/);
    assert.match(sortDirectionBlock[0], /\btype\s+enum\b/);
    assert.match(sortDirectionBlock[0], /\bvalues\s+asc\s+desc\b/);
    assert.match(sortDirectionBlock[0], /\bdefault\s+asc\b/);

    const restoreSessionBlock = ruleset.match(/field\s+restore-session\s*\{[^{}]*arg\s+1\s*\{[^{}]*\}[^{}]*\}/);
    assert.ok(restoreSessionBlock, "restore_session field block must exist");
    assert.match(restoreSessionBlock[0], /\bname\s+restore_session\b/);
    assert.match(restoreSessionBlock[0], /\btype\s+bool\b/);
    assert.match(restoreSessionBlock[0], /\bdefault\s+false\b/);

    const sessionPathBlock = ruleset.match(/field\s+session-path\s*\{[^{}]*arg\s+1\s*\{[^{}]*\}[^{}]*\}/);
    assert.ok(sessionPathBlock, "session_path field block must exist");
    assert.match(sessionPathBlock[0], /\bname\s+session_path\b/);
    assert.match(sessionPathBlock[0], /\btype\s+string\b/);
    assert.match(sessionPathBlock[0], /\blength\s+1\s+512\b/);

    assert.doesNotMatch(ruleset, /\bstart_split\b/);
    assert.doesNotMatch(ruleset, /\bsession_split\b/);
    assert.doesNotMatch(ruleset, /\bsession_left_path\b/);
    assert.doesNotMatch(ruleset, /\bsession_right_path\b/);
});

test("pack-plugin.sh creates deterministic STRAT-PLUGIN 0.5.0 .nomp archive with unpacked and fallback SHA-256 parity", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stratomicon-files-pack-"));
    try {
        const firstArchive = path.join(tempDir, "first.nomp");
        const secondArchive = path.join(tempDir, "second.nomp");
        const fallbackArchive = path.join(tempDir, "fallback.nomp");
        runPackPlugin(firstArchive);
        runPackPlugin(secondArchive);
        runPackPlugin(fallbackArchive, { STRAT_PLUGIN_BIN: "none" });
        const invalidBinArchive = path.join(tempDir, "invalid-bin.nomp");
        assert.throws(
            () => runPackPlugin(invalidBinArchive, { STRAT_PLUGIN_BIN: path.join(tempDir, "missing-strat-plugin") }),
            /STRAT_PLUGIN_BIN is not an executable file/,
            "explicit invalid STRAT_PLUGIN_BIN must fail closed instead of falling back to Python"
        );
        assert.equal(fs.existsSync(invalidBinArchive), false, "failed STRAT_PLUGIN_BIN run must not emit archive");

        const firstBytes = fs.readFileSync(firstArchive);
        const secondBytes = fs.readFileSync(secondArchive);
        const fallbackBytes = fs.readFileSync(fallbackArchive);
        assert.ok(firstBytes.length <= 32 * 1024 * 1024, ".nomp must stay <= 32 MiB");
        assert.equal(
            firstBytes.equals(secondBytes),
            true,
            "packing must be deterministic byte-for-byte"
        );
        if (process.env.STRATOMICON_VERIFY_DIST_NOMP === "1" && fs.existsSync(DEFAULT_NOMP_PATH)) {
            const distBytes = fs.readFileSync(DEFAULT_NOMP_PATH);
            assert.equal(
                computeCanonicalPackageSha256(parseZipArchive(distBytes)),
                computeCanonicalPackageSha256(parseZipArchive(firstBytes)),
                "pre-built dist .nomp archive must match freshly packed canonical SHA-256"
            );
        }
        if (process.platform !== "win32") {
            assert.equal(
                fs.statSync(fallbackArchive).mode & 0o777,
                0o644,
                "Python fallback .nomp archive must have 0644 permissions"
            );
        }

        const entries = parseZipArchive(firstBytes);
        const fallbackEntries = parseZipArchive(fallbackBytes);
        assert.ok(entries.length <= 512, "entry count must stay <= 512");

        const names = entries.map((entry) => entry.name);
        assert.deepEqual(names, EXPECTED_RUNTIME_FILES);
        assert.deepEqual(
            fallbackEntries.map((entry) => entry.name),
            EXPECTED_RUNTIME_FILES,
            "Python fallback packager must include identical runtime file set"
        );

        const foldedNames = new Set();
        for (const entry of entries) {
            assert.ok(entry.method === 0 || entry.method === 8, `allowed ZIP codec for ${entry.name}`);
            assert.equal(entry.flags & 1, 0, `encryption disallowed for ${entry.name}`);
            const unixHost = (entry.versionMadeBy >> 8) === 3;
            if (unixHost) {
                const fileMode = (entry.externalAttr >>> 16) & 0xf000;
                assert.notEqual(fileMode, 0xa000, `symlink disallowed for ${entry.name}`);
            }
            const lower = entry.name.toLowerCase();
            assert.equal(foldedNames.has(lower), false, `case collision disallowed: ${entry.name}`);
            foldedNames.add(lower);
            assert.ok(!entry.name.startsWith("docs/"), "docs dir must be excluded");
            assert.ok(!entry.name.startsWith("images/"), "images dir must be excluded");
            assert.ok(!entry.name.startsWith("scripts/"), "scripts dir must be excluded");
            assert.ok(!entry.name.startsWith("tests/"), "tests dir must be excluded");
            assert.ok(!entry.name.startsWith("types/"), "types dir must be excluded");
            assert.ok(!entry.name.startsWith("ui/kit/"), "ui/kit/ must not be bundled; Stratomicon provides context.ui");
            assert.ok(entry.name !== "AGENTS.md", "AGENTS.md must be excluded");
            assert.ok(
                entry.name !== "stratomicon-files.code-workspace",
                "stratomicon-files.code-workspace must be excluded"
            );
        }

        const extractedDir = path.join(tempDir, "unpacked");
        for (const entry of entries) {
            const targetPath = path.join(extractedDir, entry.name);
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, entry.payload);
        }

        const archiveDigest = computeCanonicalPackageSha256(entries);
        const fallbackDigest = computeCanonicalPackageSha256(fallbackEntries);
        const unpackedDigest = computeCanonicalPackageSha256(collectDirectoryEntries(extractedDir));
        assert.equal(archiveDigest, unpackedDigest, "unpacked directory and .nomp SHA-256 must match");
        assert.equal(archiveDigest, fallbackDigest, "strat-plugin and Python fallback canonical SHA-256 must match");
    } finally {
        fs.rmSync(tempDir, { force: true, recursive: true });
    }
});

test("pack-plugin.sh fails closed on runtime symlinks, multiple .wasm files, and brace-adjacent wasm blocks", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stratomicon-files-pack-sec-"));
    try {
        const mockRepo = path.join(tempDir, "repo");
        const mockScripts = path.join(mockRepo, "scripts");
        const mockUi = path.join(mockRepo, "ui");
        const mockRulesets = path.join(mockRepo, "rulesets");
        fs.mkdirSync(mockScripts, { recursive: true });
        fs.mkdirSync(mockUi, { recursive: true });
        fs.mkdirSync(mockRulesets, { recursive: true });

        fs.copyFileSync(path.join(REPOSITORY_ROOT, "scripts", "_common.sh"), path.join(mockScripts, "_common.sh"));
        fs.copyFileSync(path.join(REPOSITORY_ROOT, "scripts", "pack-plugin.sh"), path.join(mockScripts, "pack-plugin.sh"));
        if (process.platform !== "win32") {
            fs.chmodSync(path.join(mockScripts, "pack-plugin.sh"), 0o755);
        }

        const baseManifest = [
            "NOM 1.0.0",
            "",
            "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {",
            "    plugin_spec 0.5.0",
            "    id stratomicon-files",
            `    version ${EXPECTED_PLUGIN_VERSION}`,
            "    origin external",
            "    ui {",
            '        entry "ui/stratomicon-files.js"',
            "    }",
            "}",
            "",
        ].join("\n");
        fs.writeFileSync(path.join(mockRepo, "plugin.nom"), baseManifest);
        fs.writeFileSync(path.join(mockRulesets, "config.nom"), "NOM 1.0.0\n");
        fs.writeFileSync(path.join(mockUi, "stratomicon-files.js"), "export function activate() {}\n");

        const runMockPack = (outPath, extraEnv = {}) => {
            const packScript = path.join(mockScripts, "pack-plugin.sh");
            const env = { ...process.env, ...extraEnv };
            const options = { cwd: mockRepo, encoding: "utf8", env, stdio: "pipe" };
            if (process.platform === "win32") {
                const bashBin = process.env.STRATOMICON_BASH || "bash";
                return execFileSync(bashBin, [packScript, outPath], options);
            }
            return execFileSync(packScript, [outPath], options);
        };

        // 1. Clean pack produces 0644 archive in Python fallback mode.
        const cleanOut = path.join(tempDir, "clean.nomp");
        runMockPack(cleanOut, { STRAT_PLUGIN_BIN: "none" });
        assert.equal(fs.existsSync(cleanOut), true, "clean mock pack must succeed");
        if (process.platform !== "win32") {
            assert.equal(fs.statSync(cleanOut).mode & 0o777, 0o644, "fallback archive must be chmod 0644");
        }

        // 2. Multiple .wasm files must fail closed in both Python fallback and bash guard (no SIGPIPE bypass).
        const stubStrat = path.join(tempDir, "stub-strat-plugin.sh");
        fs.writeFileSync(stubStrat, "#!/usr/bin/env bash\necho 'SHOULD_NOT_RUN'\nexit 0\n");
        if (process.platform !== "win32") {
            fs.chmodSync(stubStrat, 0o755);
        }
        const wasmOne = path.join(mockUi, "a.wasm");
        const wasmTwo = path.join(mockUi, "b.wasm");
        fs.writeFileSync(wasmOne, Buffer.from([0x00, 0x61, 0x73, 0x6d]));
        fs.writeFileSync(wasmTwo, Buffer.from([0x00, 0x61, 0x73, 0x6d]));
        assert.throws(
            () => runMockPack(path.join(tempDir, "wasm-py.nomp"), { STRAT_PLUGIN_BIN: "none" }),
            /Zero-WASM invariant violated/,
            "Python fallback must reject multiple .wasm files under ui/"
        );
        if (process.platform !== "win32") {
            assert.throws(
                () => runMockPack(path.join(tempDir, "wasm-cli.nomp"), { STRAT_PLUGIN_BIN: stubStrat }),
                /Zero-WASM invariant violated/,
                "bash zero-WASM guard must reject multiple .wasm files without SIGPIPE bypass"
            );
        }
        fs.unlinkSync(wasmOne);
        fs.unlinkSync(wasmTwo);

        // 3. Brace-adjacent `wasm{` in plugin.nom must fail closed in both paths.
        fs.writeFileSync(
            path.join(mockRepo, "plugin.nom"),
            baseManifest.replace("    ui {", "    wasm{\n    }\n    ui {")
        );
        assert.throws(
            () => runMockPack(path.join(tempDir, "wasm-block-py.nomp"), { STRAT_PLUGIN_BIN: "none" }),
            /Zero-WASM invariant violated/,
            "Python fallback must reject brace-adjacent wasm{ block"
        );
        if (process.platform !== "win32") {
            assert.throws(
                () => runMockPack(path.join(tempDir, "wasm-block-cli.nomp"), { STRAT_PLUGIN_BIN: stubStrat }),
                /Zero-WASM invariant violated/,
                "bash guard must reject brace-adjacent wasm{ block"
            );
        }
        fs.writeFileSync(path.join(mockRepo, "plugin.nom"), baseManifest);

        // 4. File and directory symlinks inside runtime dirs must fail closed in Python fallback.
        if (process.platform !== "win32") {
            const outsideFile = path.join(tempDir, "secret.txt");
            fs.writeFileSync(outsideFile, "secret\n");
            const fileLink = path.join(mockUi, "linked.js");
            fs.symlinkSync(outsideFile, fileLink);
            assert.throws(
                () => runMockPack(path.join(tempDir, "symlink-file.nomp"), { STRAT_PLUGIN_BIN: "none" }),
                /Symlink disallowed inside runtime tree/,
                "Python fallback must fail closed on symlinked file under ui/"
            );
            fs.unlinkSync(fileLink);

            const outsideDir = path.join(tempDir, "ext-dir");
            fs.mkdirSync(outsideDir, { recursive: true });
            const dirLink = path.join(mockUi, "linked-dir");
            fs.symlinkSync(outsideDir, dirLink);
            assert.throws(
                () => runMockPack(path.join(tempDir, "symlink-dir.nomp"), { STRAT_PLUGIN_BIN: "none" }),
                /Symlink disallowed inside runtime tree/,
                "Python fallback must fail closed on symlinked directory under ui/"
            );
            fs.unlinkSync(dirLink);
        }
    } finally {
        fs.rmSync(tempDir, { force: true, recursive: true });
    }
});

test("stratomicon-files.code-workspace stays aligned with repo tooling and excludes HELPER_SCRIPTS", () => {
    const workspacePath = path.join(REPOSITORY_ROOT, "stratomicon-files.code-workspace");
    assert.ok(fs.existsSync(workspacePath), "stratomicon-files.code-workspace must exist");

    const script = [
        "import importlib.util, json, pathlib, sys",
        "repo_root = pathlib.Path(sys.argv[1])",
        "temp_root = pathlib.Path(sys.argv[2])",
        "spec = importlib.util.spec_from_file_location('check_rules', repo_root / 'scripts' / 'check-rules.py')",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "assert '.code-workspace' in mod.TEXT_EXTENSIONS, '.code-workspace must be hygiene-checked'",
        "repo_errors = []",
        "mod.check_workspace_config(repo_errors, root=repo_root)",
        "assert repo_errors == [], f'unexpected repo workspace errors: {repo_errors}'",
        "drift_errors = []",
        "mod.check_workspace_config(drift_errors, root=temp_root)",
        "print(json.dumps(drift_errors))",
    ].join("\n");

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stratomicon-files-workspace-"));
    try {
        fs.mkdirSync(path.join(tempDir, "scripts"), { recursive: true });
        fs.mkdirSync(path.join(tempDir, "tests"), { recursive: true });
        fs.writeFileSync(
            path.join(tempDir, "plugin.nom"),
            "NOM 1.0.0\nplugin x 2026-12-06T00:00:00Z {\n    id stratomicon-files\n}\n"
        );
        fs.writeFileSync(path.join(tempDir, ".gitignore"), "/dist\n/coverage\n");
        const addedScript = path.join(tempDir, "scripts", "new-tool.sh");
        fs.writeFileSync(addedScript, "#!/usr/bin/env bash\n");
        fs.chmodSync(addedScript, 0o755);
        // Executable wt-title.py simulates Windows os.X_OK == True and must remain excluded via HELPER_SCRIPTS.
        const helperScript = path.join(tempDir, "scripts", "wt-title.py");
        fs.writeFileSync(helperScript, "#!/usr/bin/env python3\n");
        fs.chmodSync(helperScript, 0o755);

        const driftedWorkspace = {
            folders: [{ name: "wrong-name", path: "." }],
            settings: {
                "editor.insertSpaces": true,
                "editor.tabSize": 4,
                "files.encoding": "utf8",
                "files.eol": "\r\n",
                "files.insertFinalNewline": true,
                "files.trimFinalNewlines": true,
                "files.trimTrailingWhitespace": true,
                "[markdown]": { "files.trimTrailingWhitespace": false },
                "files.watcherExclude": { "**/dist/**": true },
                "search.exclude": { "**/dist/**": true },
            },
            tasks: {
                version: "2.0.0",
                tasks: [
                    {
                        label: "Stale task",
                        type: "shell",
                        command: "bash",
                        args: ["scripts/missing.sh"],
                        problemMatcher: [
                            {
                                owner: "broken",
                                pattern: { regexp: "[unclosed" },
                            },
                        ],
                    },
                ],
            },
            launch: {
                version: "0.2.0",
                configurations: [
                    {
                        name: "Broken launch",
                        type: "node",
                        request: "launch",
                        runtimeArgs: ["--test", "tests/missing.test.mjs"],
                    },
                ],
            },
        };
        fs.writeFileSync(
            path.join(tempDir, "stratomicon-files.code-workspace"),
            `${JSON.stringify(driftedWorkspace, null, 4)}\n`
        );

        const stdout = execFileSync(
            resolvePythonExecutable(),
            ["-B", "-c", script, REPOSITORY_ROOT, tempDir],
            { cwd: REPOSITORY_ROOT, encoding: "utf8" }
        );
        const driftErrors = JSON.parse(stdout);
        const joined = driftErrors.join("\n");
        assert.match(joined, /wrong-name/);
        assert.match(joined, /files\.eol/);
        assert.match(joined, /\[markdown\]/);
        assert.match(joined, /scripts\/missing\.sh/);
        assert.match(joined, /scripts\/new-tool\.sh/);
        assert.doesNotMatch(joined, /scripts\/wt-title\.py/);
        assert.match(joined, /coverage/);
        assert.match(joined, /tests\/missing\.test\.mjs/);
        assert.match(joined, /problemMatcher/);
    } finally {
        fs.rmSync(tempDir, { force: true, recursive: true });
    }
});

test("check-rules.py validates comment-aware NOM parity, version-mirror drift, and comment-stripped JS DAG", () => {
    const script = [
        "import importlib.util, json, pathlib, sys",
        "repo_root = pathlib.Path(sys.argv[1])",
        "temp_root = pathlib.Path(sys.argv[2])",
        "spec = importlib.util.spec_from_file_location('check_rules', repo_root / 'scripts' / 'check-rules.py')",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "repo_errors = []",
        "repo_ver = mod.check_manifest_and_ruleset_parity(repo_errors, root=repo_root)",
        "assert repo_errors == [], f'unexpected repo manifest errors: {repo_errors}'",
        "assert repo_ver is not None",
        "mod.check_version_mirrors(repo_ver, repo_errors, root=repo_root)",
        "assert repo_errors == [], f'unexpected repo mirror errors: {repo_errors}'",
        "fixture_errors = []",
        "fixture_ver = mod.check_manifest_and_ruleset_parity(fixture_errors, root=temp_root)",
        "mirror_errors = []",
        "mod.check_version_mirrors(fixture_ver, mirror_errors, root=temp_root)",
        "js_errors = []",
        "js_advisories = []",
        "js_files = mod.iter_workspace_files(temp_root)",
        "mod.check_js_rules(js_files, js_errors, js_advisories, root=temp_root)",
        "print(json.dumps({'fixture_errors': fixture_errors, 'fixture_ver': fixture_ver, 'mirror_errors': mirror_errors, 'js_errors': js_errors}))",
    ].join("\n");

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stratomicon-files-mirrors-"));
    try {
        const stale = "0.0.1";
        const verKey = "version";
        const writeFixture = (rel, content) => {
            const full = path.join(tempDir, rel);
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content);
        };
        writeFixture(
            "plugin.nom",
            [
                "NOM 1.0.0",
                "plugin 5fIlEbRw01 2026-12-06T00:00:00Z {",
                "    plugin_spec 0.5.0",
                "    id stratomicon-files",
                `    # ${verKey} 9.9.9 }`,
                `    ${verKey} ${EXPECTED_PLUGIN_VERSION} # active plugin version`,
                "    origin external",
                "    ui_slot slot-window 2026-12-06T00:00:00Z {",
                `        ${verKey} ${stale}`,
                "    }",
                "}",
                "",
            ].join("\n")
        );
        writeFixture(
            "rulesets/config.nom",
            [
                "NOM 1.0.0",
                "ruleset 5fIlRsCf01 2026-12-06T00:00:00Z {",
                "    ruleset_spec 0.5.0",
                `    ${verKey} ${EXPECTED_RULESET_SCHEMA_VERSION}`,
                "    namespace stratomicon-files",
                "}",
                "",
            ].join("\n")
        );
        writeFixture("README.md", `Stratomicon Files (\`${stale}\`)\nstratomicon-files-${stale}.nomp\n`);
        writeFixture("docs/architecture.md", `\`stratomicon-files\` (\`${stale}\`)\nstratomicon-files-${stale}.nomp\n`);
        writeFixture(
            "docs/codebase-map.md",
            `\`docs/specs/plugin-contract.md\`: Normative \`${stale}\` contract\n\`${verKey} ${stale}\`\n`
        );
        writeFixture("docs/guides/development.md", `\`stratomicon-files\` (\`${stale}\`)\nstratomicon-files-${stale}.nomp\n`);
        writeFixture(
            "docs/specs/plugin-contract.md",
            `# Stratomicon Files Plugin Contract (v${stale})\nThis specification defines the \`${stale}\` manifest.\n\`${verKey} ${stale}\`\n`
        );
        writeFixture("docs/specs/stratomicon-host-api-extensions.md", `\`stratomicon-files\` (\`${stale}\`)\n`);
        writeFixture("tests/package_parity.test.mjs", `const EXPECTED_PLUGIN_VERSION = "${stale}";\n`);

        // Commented-out cycle must be ignored; dynamic import cycle must be detected (even after a regex literal containing ").
        writeFixture(
            "ui/alpha.js",
            'const BAD = /[<>:"|?*]/;\n// import "./beta.js";\n/* import "./beta.js"; */\nexport const a = BAD;\n'
        );
        writeFixture("ui/beta.js", 'import { a } from "./alpha.js";\nexport const b = a;\n');
        writeFixture(
            "ui/dyn_one.js",
            'const RE = /[<>:"|?*]/;\nexport const load = () => import("./dyn_two.js");\nexport const re = RE;\n'
        );
        writeFixture("ui/dyn_two.js", 'import { load } from "./dyn_one.js";\nexport const two = load;\n');

        const stdout = execFileSync(
            resolvePythonExecutable(),
            ["-B", "-c", script, REPOSITORY_ROOT, tempDir],
            { cwd: REPOSITORY_ROOT, encoding: "utf8" }
        );
        const result = JSON.parse(stdout);
        assert.deepEqual(result.fixture_errors, []);
        assert.equal(result.fixture_ver, EXPECTED_PLUGIN_VERSION);

        const joinedMirrors = result.mirror_errors.join("\n");
        for (const mirrorPath of [
            "README.md",
            "docs/architecture.md",
            "docs/codebase-map.md",
            "docs/guides/development.md",
            "docs/specs/plugin-contract.md",
            "docs/specs/stratomicon-host-api-extensions.md",
            "tests/package_parity.test.mjs",
        ]) {
            assert.ok(joinedMirrors.includes(mirrorPath), `expected mirror drift error for ${mirrorPath}`);
        }

        const joinedJs = result.js_errors.join("\n");
        assert.doesNotMatch(joinedJs, /alpha\.js/);
        assert.match(joinedJs, /dyn_one\.js -> ui\/dyn_two\.js -> ui\/dyn_one\.js/);
    } finally {
        fs.rmSync(tempDir, { force: true, recursive: true });
    }
});

test("ui/stratomicon-files.css conforms to STRAT-UIKIT-004 token, scoping, layering, and motion rules", () => {
    const css = fs.readFileSync(path.join(REPOSITORY_ROOT, "ui", "stratomicon-files.css"), "utf8");
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");

    assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, "CSS must not hardcode literal hex colors");
    assert.doesNotMatch(stripped, /\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/i, "CSS must not hardcode literal color functions");
    assert.doesNotMatch(stripped, /:root\b/, "plugin CSS must not override :root tokens");
    assert.doesNotMatch(stripped, /!important\b/i, "plugin CSS must not use !important");
    assert.match(stripped, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/, "CSS must respect prefers-reduced-motion");
    assert.doesNotMatch(stripped, /\.sf-columns-(?:view|list|detail)\b|\.sf-pane-body-columns\b|\.sf-col-(?:row|name)\b/, "CSS must not retain removed Columns view rules");

    for (const match of stripped.matchAll(/z-index\s*:\s*(-?\d+)/gi)) {
        const value = Number.parseInt(match[1], 10);
        assert.ok(value <= 1200, `plugin z-index ${value} must not exceed STRAT-UIKIT extensionOverlay ceiling 1200`);
    }
});

test("resolveStratomiconUiEntryPath supports explicit override, sibling checkout, and linked worktrees", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stratomicon-files-ui-resolve-"));
    try {
        const siblingUiDir = path.join(tempDir, "stratomicon", "frontend", "stratomicon-ui");
        const siblingUiEntry = path.join(siblingUiDir, "index.js");
        fs.mkdirSync(siblingUiDir, { recursive: true });
        fs.writeFileSync(siblingUiEntry, "export const STRATOMICON_UI = {};\n");

        // Primary checkout resolves ../stratomicon directly.
        const primaryRepo = path.join(tempDir, "stratomicon-files");
        fs.mkdirSync(path.join(primaryRepo, ".git", "worktrees", "feature-a"), { recursive: true });
        fs.writeFileSync(
            path.join(primaryRepo, ".git", "worktrees", "feature-a", "commondir"),
            "../..\n"
        );
        assert.equal(
            resolveStratomiconUiEntryPath({ env: {}, repoRoot: primaryRepo }),
            siblingUiEntry
        );

        // Linked worktree in an arbitrary directory resolves via .git -> commondir -> primary sibling.
        const customWorktree = path.join(tempDir, "custom-wt-root", "nested", "feature-a");
        fs.mkdirSync(customWorktree, { recursive: true });
        fs.writeFileSync(
            path.join(customWorktree, ".git"),
            `gitdir: ${path.join(primaryRepo, ".git", "worktrees", "feature-a")}\n`
        );
        assert.equal(
            resolveStratomiconUiEntryPath({ env: {}, repoRoot: customWorktree }),
            siblingUiEntry
        );

        // Standard sibling worktree (../stratomicon-files-wt/<slug>) resolves even without .git file.
        const siblingWorktree = path.join(tempDir, "stratomicon-files-wt", "feature-b");
        fs.mkdirSync(siblingWorktree, { recursive: true });
        assert.equal(
            resolveStratomiconUiEntryPath({ env: {}, repoRoot: siblingWorktree }),
            siblingUiEntry
        );

        // Explicit STRATOMICON_UI_PATH override works for both directory and file paths, and fails closed when missing.
        assert.equal(
            resolveStratomiconUiEntryPath({
                env: { STRATOMICON_UI_PATH: siblingUiDir },
                repoRoot: customWorktree,
            }),
            siblingUiEntry
        );
        // STRATOMICON_SDK_DIR resolves both test-host and sibling stratomicon-ui cleanly.
        const sdkDir = path.join(tempDir, "stratomicon", "sdk");
        const sdkTestHost = path.join(sdkDir, "plugin-test-host", "index.mjs");
        fs.mkdirSync(path.dirname(sdkTestHost), { recursive: true });
        fs.writeFileSync(sdkTestHost, "export function createPluginTestHost() {}\n");
        assert.equal(
            resolveStratomiconSdkTestHostPath({ env: { STRATOMICON_SDK_DIR: sdkDir }, repoRoot: customWorktree }),
            sdkTestHost
        );
        assert.equal(
            resolveStratomiconSdkTestHostPath({ env: {}, repoRoot: primaryRepo }),
            sdkTestHost
        );
        assert.equal(
            resolveStratomiconUiEntryPath({ env: { STRATOMICON_SDK_DIR: sdkDir }, repoRoot: customWorktree }),
            siblingUiEntry
        );
        assert.throws(
            () =>
                resolveStratomiconUiEntryPath({
                    env: { STRATOMICON_UI_PATH: path.join(tempDir, "missing-ui") },
                    repoRoot: primaryRepo,
                }),
            /Could not locate Stratomicon's stratomicon-ui entrypoint/
        );
    } finally {
        fs.rmSync(tempDir, { force: true, recursive: true });
    }
});
