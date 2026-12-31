// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    buildPreviewCacheKey,
    buildThumbnailCacheKey,
    formatThumbnailErrorSummary,
    isPreviewInspectableEntry,
    isRetryableThumbnailError,
    isSafeThumbnailUrl,
    isThumbnailEligibleEntry,
    normalizeCacheBustToken,
    normalizeCacheBustToken as reexportedNormalizeCacheBustToken,
    resolveThumbnailTarget,
} from "../ui/domain/file_browser_thumbnail_policy.js";
import { normalizeFilePreview } from "../ui/ops/file_browser_preview_cache.js";
import { createExplorerThumbnailService } from "../ui/ops/file_browser_thumbnails.js";
import { createMockThumbnailsApi, MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";

function createEntry(overrides = {}) {
    const isDir = Boolean(overrides.isDir);
    const name = overrides.name ?? (isDir ? "docs" : "photo.png");
    const path = overrides.path ?? `/home/stefan/${name}`;
    return {
        childCount: isDir ? 2 : null,
        createdAtMs: 1796550000000,
        documentId: null,
        extension: isDir ? "" : name.includes(".") ? name.split(".").pop().toLowerCase() : "",
        isDir,
        isExecutable: false,
        isHidden: false,
        isNom: name.toLowerCase().endsWith(".nom"),
        isReadonly: false,
        isSymlink: false,
        mimeType: isDir ? "inode/directory" : "",
        modifiedAtMs: 1796551000000,
        name,
        originalPath: null,
        path,
        permissionsText: "rw-r--r--",
        sizeBytes: isDir ? 0 : 4096,
        symlinkTarget: null,
        trashId: null,
        ...overrides,
    };
}

function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, reject, resolve };
}

function createFakeIntersectionObserverClass() {
    /** @type {Array<{ callback: Function, disconnected: boolean, observed: Set<any>, options: any }>} */
    const instances = [];
    class FakeIntersectionObserver {
        constructor(callback, options = {}) {
            this.record = {
                callback,
                disconnected: false,
                observed: new Set(),
                options,
            };
            instances.push(this.record);
        }

        disconnect() {
            this.record.disconnected = true;
            this.record.observed.clear();
        }

        observe(element) {
            this.record.observed.add(element);
        }

        unobserve(element) {
            this.record.observed.delete(element);
        }
    }

    const trigger = (element, isIntersecting) => {
        for (const record of instances) {
            if (!record.disconnected && record.observed.has(element)) {
                record.callback([{ isIntersecting, target: element }]);
            }
        }
    };

    return { FakeIntersectionObserver, instances, trigger };
}

async function flushMicrotasks(rounds = 8) {
    for (let index = 0; index < rounds; index += 1) {
        await Promise.resolve();
    }
}

test("isThumbnailEligibleEntry classifies supported visual, media, document, 3D, and font formats accurately", () => {
    const eligibleEntries = [
        createEntry({ name: "photo.png" }),
        createEntry({ name: "camera.HEIC" }),
        createEntry({ name: "vector.svg" }),
        createEntry({ name: "animated.gif" }),
        createEntry({ name: "scan.tiff" }),
        createEntry({ name: "layered.psd" }),
        createEntry({ name: "art.kra" }),
        createEntry({ name: "paper.pdf" }),
        createEntry({ name: "book.epub" }),
        createEntry({ name: "slides.pptx" }),
        createEntry({ name: "report.odt" }),
        createEntry({ name: "letter.rtf" }),
        createEntry({ name: "clip.mp4" }),
        createEntry({ name: "movie.mkv" }),
        createEntry({ name: "track.flac" }),
        createEntry({ name: "model.stl" }),
        createEntry({ name: "scene.blend" }),
        createEntry({ name: "typeface.woff2" }),
        createEntry({ extension: "custom", mimeType: "image/x-custom", name: "custom.imgx" }),
        createEntry({ extension: "rawvid", mimeType: "video/mp4; codecs=avc1", name: "stream.rawvid" }),
        createEntry({ extension: "bin", mimeType: "application/pdf", name: "unnamed.bin" }),
        createEntry({ extension: "bin", mimeType: "application/x-krita", name: "canvas.bin" }),
        createEntry({ extension: "bin", mimeType: "application/x-blender", name: "mesh.bin" }),
        createEntry({ extension: "bin", mimeType: "application/rtf", name: "doc.bin" }),
    ];
    for (const entry of eligibleEntries) {
        assert.equal(isThumbnailEligibleEntry(entry), true, `expected ${entry.name} (${entry.mimeType}) to be eligible`);
    }

    const ineligibleEntries = [
        null,
        createEntry({ isDir: true, name: "Photos" }),
        createEntry({ isSymlink: true, name: "link.png" }),
        createEntry({ name: "deleted.png", trashId: "trash-1" }),
        createEntry({ isNom: true, name: "note.nom" }),
        createEntry({ name: "empty.png", sizeBytes: 0 }),
        createEntry({ name: "readme.md" }),
        createEntry({ name: "notes.txt" }),
        createEntry({ name: "index.ts" }),
        createEntry({ name: "app.js" }),
        createEntry({ name: "main.rs" }),
        createEntry({ name: "config.json" }),
        createEntry({ name: "archive.zip" }),
        createEntry({ name: "package.nomp" }),
    ];
    for (const entry of ineligibleEntries) {
        assert.equal(
            isThumbnailEligibleEntry(entry),
            false,
            `expected ${entry ? entry.name : "null"} to be ineligible`
        );
    }
});

test("resolveThumbnailTarget and isPreviewInspectableEntry enforce vault/system path and safety boundaries", () => {
    assert.deepEqual(
        resolveThumbnailTarget(createEntry({ path: "assets/photo.png" }), "vault"),
        { kind: "vault", relativePath: "assets/photo.png" }
    );
    assert.deepEqual(
        resolveThumbnailTarget(createEntry({ path: "/home/stefan/photo.png" }), "system"),
        { kind: "system", path: "/home/stefan/photo.png" }
    );
    assert.equal(resolveThumbnailTarget(createEntry({ path: "../escape.png" }), "vault"), null);
    assert.equal(resolveThumbnailTarget(createEntry({ path: ".stratomicon/secret.png" }), "vault"), null);
    assert.equal(resolveThumbnailTarget(createEntry({ path: "" }), "vault"), null);
    assert.equal(resolveThumbnailTarget(createEntry({ path: "/home/stefan/../etc/passwd" }), "system"), null);
    assert.equal(resolveThumbnailTarget(createEntry({ path: "/home/stefan/\u202eimg.png" }), "system"), null);

    // Folders and .nom files are preview-inspectable when non-symlink and non-trashed.
    assert.equal(isPreviewInspectableEntry(createEntry({ isDir: true, path: "docs" }), "vault"), true);
    assert.equal(isPreviewInspectableEntry(createEntry({ isNom: true, name: "a.nom", path: "docs/a.nom" }), "vault"), true);
    assert.equal(isPreviewInspectableEntry(createEntry({ isSymlink: true, path: "/home/stefan/link.png" }), "system"), false);
    assert.equal(isPreviewInspectableEntry(createEntry({ path: "/home/stefan/t.png", trashId: "t1" }), "system"), false);
});

test("isSafeThumbnailUrl enforces strict safe scheme and non-SVG raster allowlist", () => {
    const allowed = [
        "blob:null/1234-5678",
        "data:image/png;base64,iVBORw0KGgo=",
        "data:image/gif;base64,R0lGODlh",
        "data:image/webp;base64,UklGR",
        "data:image/jpeg;base64,/9j/4AAQ",
        "data:image/apng;base64,iVBORw0KGgo=",
        "stratomicon-plugin://localhost/thumb/vault/md/photo.png",
        "http://127.0.0.1:3847/api/thumbnails/vault/md/photo.png",
        "https://localhost/api/thumbnails/vault/lg/photo.png",
    ];
    for (const candidate of allowed) {
        assert.equal(isSafeThumbnailUrl(candidate), true, `expected URL to be allowed: ${candidate}`);
    }

    const rejected = [
        "",
        null,
        "javascript:alert(1)",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "//evil.example/a.png",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "data:text/html;base64,PHNjcmlwdD4=",
        "https://evil.example/tracker.png",
        "http://192.168.1.5:8080/thumb.png",
        "http://user:pass@127.0.0.1:3847/thumb.png",
        "blob:null/bad\nurl",
    ];
    for (const candidate of rejected) {
        assert.equal(isSafeThumbnailUrl(candidate), false, `expected URL to be rejected: ${String(candidate)}`);
    }
});

test("formatThumbnailErrorSummary and isRetryableThumbnailError classify Stratomicon thumbnail error codes", () => {
    assert.equal(formatThumbnailErrorSummary("thumbnail_too_large"), "File exceeds thumbnail size limit");
    assert.equal(formatThumbnailErrorSummary("thumbnail_timeout"), "Thumbnail timed out");
    assert.equal(formatThumbnailErrorSummary("thumbnail_os_backend_unavailable"), "OS thumbnailer unavailable");
    assert.equal(formatThumbnailErrorSummary("thumbnail_os_backend_failed"), "OS thumbnailer failed");
    assert.equal(formatThumbnailErrorSummary("thumbnail_provider_failed"), "Thumbnail provider failed");
    assert.equal(formatThumbnailErrorSummary("thumbnail_invalid_output"), "Invalid thumbnail output");
    assert.equal(formatThumbnailErrorSummary("path_excluded"), "Excluded path");

    assert.equal(isRetryableThumbnailError("thumbnail_timeout"), true);
    assert.equal(isRetryableThumbnailError("thumbnail_os_backend_failed"), true);
    assert.equal(isRetryableThumbnailError("thumbnail_provider_failed"), true);
    assert.equal(isRetryableThumbnailError("thumbnail_too_large"), false);
    assert.equal(isRetryableThumbnailError("path_excluded"), false);
    assert.equal(isRetryableThumbnailError("host_permission_approval_required"), false);
});

test("thumbnail service enforces bounded concurrency, high priority ordering, singleflight dedup, and independent waiter abort", async () => {
    const lifecycle = new AbortController();
    const pendingByPath = new Map();
    const callOrder = [];
    let activeCount = 0;
    let maxActiveObserved = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                request(options) {
                    const key = options.target.path;
                    callOrder.push(key);
                    activeCount += 1;
                    maxActiveObserved = Math.max(maxActiveObserved, activeCount);
                    const deferred = createDeferred();
                    pendingByPath.set(key, { deferred, options });
                    options.signal?.addEventListener(
                        "abort",
                        () => {
                            const err = new Error("Aborted");
                            err.code = "aborted";
                            deferred.reject(err);
                        },
                        { once: true }
                    );
                    return deferred.promise.finally(() => {
                        activeCount -= 1;
                    });
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        maxConcurrent: 2,
    });

    const e1 = createEntry({ name: "1.png", path: "/home/stefan/1.png" });
    const e2 = createEntry({ name: "2.png", path: "/home/stefan/2.png" });
    const e3 = createEntry({ name: "3.png", path: "/home/stefan/3.png" });
    const eHigh = createEntry({ name: "hero.png", path: "/home/stefan/hero.png" });

    // Start 2 normal requests (fills concurrency=2), then 1 normal queued, then 1 high-priority queued.
    const waiter1aAbort = new AbortController();
    const p1a = service.requestThumbnail({ entry: e1, mode: "system", signal: waiter1aAbort.signal, size: "md" });
    // Duplicate singleflight waiter for e1 must NOT spawn a second RPC.
    const p1b = service.requestThumbnail({ entry: e1, mode: "system", size: "md" });
    const p2 = service.requestThumbnail({ entry: e2, mode: "system", size: "md" });
    const p3 = service.requestThumbnail({ entry: e3, mode: "system", size: "md" });
    const pHigh = service.requestThumbnail({ entry: eHigh, mode: "system", priority: "high", size: "lg" });

    await flushMicrotasks();
    assert.equal(maxActiveObserved, 2, "must cap inflight RPCs at maxConcurrent=2");
    assert.deepEqual(callOrder, ["/home/stefan/1.png", "/home/stefan/2.png"]);

    // Aborting waiter 1a must NOT cancel shared singleflight RPC while waiter 1b still waits.
    waiter1aAbort.abort();
    await assert.rejects(() => p1a, (error) => error?.code === "aborted");
    assert.equal(pendingByPath.get("/home/stefan/1.png").options.signal.aborted, false);

    // Resolve e1 -> high-priority hero.png must run BEFORE normal-priority 3.png!
    let releasedCount = 0;
    pendingByPath.get("/home/stefan/1.png").deferred.resolve({
        animated: false,
        cacheHit: false,
        contentType: "image/png",
        etag: '"1"',
        height: 128,
        providerId: "os:linux:glycin",
        release() {
            releasedCount += 1;
        },
        sourceHeight: 400,
        sourceWidth: 600,
        status: "ready",
        url: "blob:null/thumb-1",
        width: 192,
    });
    const r1b = await p1b;
    assert.equal(r1b.status, "ready");
    assert.equal(r1b.url, "blob:null/thumb-1");
    await flushMicrotasks();
    assert.deepEqual(
        callOrder,
        ["/home/stefan/1.png", "/home/stefan/2.png", "/home/stefan/hero.png"],
        "high-priority Inspector thumbnail must dequeue before normal grid items"
    );

    // Resolve remaining jobs cleanly and dispose.
    for (const key of ["/home/stefan/2.png", "/home/stefan/hero.png"]) {
        pendingByPath.get(key).deferred.resolve({
            animated: false,
            cacheHit: false,
            contentType: "image/png",
            etag: '"x"',
            height: 128,
            providerId: "os:linux:glycin",
            release() {},
            sourceHeight: 128,
            sourceWidth: 128,
            status: "ready",
            url: `blob:null/${key}`,
            width: 128,
        });
    }
    await Promise.all([p2, pHigh]);
    await flushMicrotasks();
    assert.equal(callOrder.at(-1), "/home/stefan/3.png");
    pendingByPath.get("/home/stefan/3.png").deferred.resolve({
        animated: false,
        mimeType: "image/png",
        status: "unsupported",
    });
    const r3 = await p3;
    assert.equal(r3.status, "unsupported");

    r1b.release();
    service.dispose();
    assert.equal(releasedCount, 1, "dispose must revoke cached blob URL exactly once");
});

test("ref-counted LRU cache keeps referenced blobs alive, revokes evicted unreferenced blobs, and handles strict errors + retry", async () => {
    const lifecycle = new AbortController();
    const releasedUrls = [];
    const loggedWarnings = [];
    let rpcCalls = 0;
    let failNextFlaky = true;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    rpcCalls += 1;
                    const targetPath = options.target.path;
                    if (targetPath.endsWith("flaky.png") && failNextFlaky) {
                        const err = new Error("Backend timed out");
                        err.code = "thumbnail_timeout";
                        throw err;
                    }
                    if (targetPath.endsWith("bad-url.png")) {
                        return {
                            animated: false,
                            cacheHit: false,
                            contentType: "image/png",
                            etag: '"bad"',
                            height: 64,
                            providerId: "plugin:evil",
                            release() {
                                releasedUrls.push("bad-url-released");
                            },
                            sourceHeight: 64,
                            sourceWidth: 64,
                            status: "ready",
                            url: "javascript:alert(1)",
                            width: 64,
                        };
                    }
                    const url = `blob:null/thumb-${rpcCalls}`;
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${rpcCalls}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url,
                        width: 64,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        logWarning: (eventName, error) => loggedWarnings.push({ code: error?.code, eventName }),
        maxCacheEntries: 2,
    });

    const a = createEntry({ name: "a.png", path: "/home/stefan/a.png" });
    const b = createEntry({ name: "b.png", path: "/home/stefan/b.png" });
    const c = createEntry({ name: "c.png", path: "/home/stefan/c.png" });

    // Acquire a (refCount=1), acquire+release b (refCount=0), acquire c -> evicts b (unreferenced), NOT a!
    const resA = await service.requestThumbnail({ entry: a, mode: "system", size: "md" });
    const resB = await service.requestThumbnail({ entry: b, mode: "system", size: "md" });
    resB.release();
    const resC = await service.requestThumbnail({ entry: c, mode: "system", size: "md" });

    assert.deepEqual(releasedUrls, [resB.url], "LRU must evict unreferenced entry b and keep referenced entry a");
    // Cache hit for a must not trigger new RPC.
    const callsBeforeHit = rpcCalls;
    const resA2 = await service.requestThumbnail({ entry: a, mode: "system", size: "md" });
    assert.equal(rpcCalls, callsBeforeHit, "cached entry must avoid duplicate RPC");
    assert.equal(resA2.url, resA.url);
    resA.release();
    resA2.release();
    resC.release();

    // Unsafe URL from provider must be rejected and immediately released.
    const badEntry = createEntry({ name: "bad-url.png", path: "/home/stefan/bad-url.png" });
    await assert.rejects(
        () => service.requestThumbnail({ entry: badEntry, mode: "system", size: "md" }),
        (error) => error?.code === "thumbnail_invalid_output"
    );
    assert.ok(releasedUrls.includes("bad-url-released"), "unsafe thumbnail result must be released immediately");

    // Operational error propagates strictly, is cached against repeat storms, and retries on bypassErrorCache.
    const flaky = createEntry({ name: "flaky.png", path: "/home/stefan/flaky.png" });
    await assert.rejects(
        () => service.requestThumbnail({ entry: flaky, mode: "system", size: "md" }),
        (error) => error?.code === "thumbnail_timeout"
    );
    const callsAfterFirstFail = rpcCalls;
    await assert.rejects(
        () => service.requestThumbnail({ entry: flaky, mode: "system", size: "md" }),
        (error) => error?.code === "thumbnail_timeout"
    );
    assert.equal(rpcCalls, callsAfterFirstFail, "cached error must prevent retry storms on scroll");
    assert.equal(loggedWarnings.filter((item) => item.code === "thumbnail_timeout").length, 1);

    failNextFlaky = false;
    const retried = await service.requestThumbnail({
        bypassErrorCache: true,
        entry: flaky,
        mode: "system",
        size: "md",
    });
    assert.equal(retried.status, "ready");
    retried.release();

    service.dispose();
    assert.ok(releasedUrls.includes(resA.url), "dispose must release all remaining cached blob URLs");
    assert.ok(releasedUrls.includes(resC.url));
    assert.ok(releasedUrls.includes(retried.url));
});

test("pane thumbnail scope observes post-mount via IntersectionObserver, trims on trimMemory, and restores on visibility return", async () => {
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, instances, trigger } = createFakeIntersectionObserverClass();
    const lifecycle = new AbortController();
    const releasedUrls = [];
    let rpcSeq = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    rpcSeq += 1;
                    const url = `blob:null/pane-${rpcSeq}`;
                    return {
                        animated: options.target.path.endsWith(".gif"),
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${rpcSeq}"`,
                        height: 128,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 200,
                        sourceWidth: 300,
                        status: "ready",
                        url,
                        width: 192,
                    };
                },
            }),
        }),
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
    });

    const scrollContainer = documentObject.createElement("div");
    const tile = documentObject.createElement("div");
    const placeholder = documentObject.createElement("span");
    const img = documentObject.createElement("img");
    img.hidden = true;
    tile.append(placeholder, img);
    scrollContainer.appendChild(tile);
    documentObject.body.appendChild(scrollContainer);

    const scope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        scrollContainer,
    });
    scope.registerSlot({
        entry: createEntry({ name: "clip.gif", path: "/home/stefan/clip.gif" }),
        imageElement: img,
        mode: "system",
        placeholderElement: placeholder,
        preserveAnimation: true,
        size: "md",
        tileElement: tile,
    });

    // Before observeAll(), zero requests fire.
    await flushMicrotasks();
    assert.equal(rpcSeq, 0);

    scope.observeAll();
    assert.equal(instances.length, 1);
    assert.equal(rpcSeq, 0, "must wait for IntersectionObserver callback before requesting");

    // Enter viewport -> loads thumbnail and hides placeholder.
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 1);
    assert.equal(img.src, "blob:null/pane-1");
    assert.equal(img.hidden, false);
    assert.equal(placeholder.hidden, true);
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(tile.getAttribute("data-sf-thumb-animated"), "true");

    // trimMemory detaches src, restores placeholder, and revokes blob URLs.
    service.trimMemory();
    assert.equal(img.getAttribute("src"), null);
    assert.equal(img.hidden, true);
    assert.equal(placeholder.hidden, false);
    assert.deepEqual(releasedUrls, ["blob:null/pane-1"]);

    // Returning to visible re-observes and reloads thumbnail cleanly.
    service.restoreTrimmed();
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 2);
    assert.equal(img.src, "blob:null/pane-2");
    assert.equal(img.hidden, false);

    scope.dispose();
    assert.equal(instances.every((item) => item.disconnected), true);
    service.dispose();
    assert.deepEqual(releasedUrls, ["blob:null/pane-1", "blob:null/pane-2"]);
});

test("bindInspectorStage supports strict error caption + manual Retry and inspectEntryPreview caches sanitized Tier B previews", async () => {
    const documentObject = new MockDocument();
    const lifecycle = new AbortController();
    let failThumb = true;
    let previewCalls = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            previews: {
                async inspect({ target }) {
                    previewCalls += 1;
                    return {
                        animated: false,
                        coverRelativePath: target.relativePath === "docs/note.nom" ? "../escape.png" : "assets/cover.png",
                        excerptLines: ["Line 1\u0007", "Line 2"],
                        fileName: "note.nom",
                        height: null,
                        kind: "document",
                        metadata: [{ key: "blocks", label: "Blocks", value: "4" }],
                        mimeType: "text/plain",
                        sizeBytes: 256,
                        thumbnailSupported: false,
                        title: "My note",
                        width: null,
                    };
                },
            },
            thumbnails: createMockThumbnailsApi({
                async request() {
                    if (failThumb) {
                        const err = new Error("Thumbnailer failed");
                        err.code = "thumbnail_os_backend_failed";
                        throw err;
                    }
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: '"ok"',
                        height: 256,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 800,
                        sourceWidth: 1200,
                        status: "ready",
                        url: "blob:null/inspector-ok",
                        width: 384,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
    });

    const stage = documentObject.createElement("div");
    const placeholder = documentObject.createElement("span");
    stage.appendChild(placeholder);
    documentObject.body.appendChild(stage);

    const binding = service.bindInspectorStage({
        documentObject,
        entry: createEntry({ name: "photo.png", path: "assets/photo.png" }),
        mode: "vault",
        placeholderElement: placeholder,
        preserveAnimation: true,
        size: "lg",
        stageElement: stage,
        ui: STRATOMICON_UI,
    });
    await flushMicrotasks();

    assert.equal(stage.getAttribute("data-sf-thumb-state"), "error");
    assert.equal(stage.getAttribute("data-sf-thumb-error-code"), "thumbnail_os_backend_failed");
    const retryButton = stage.querySelector("[data-sf-thumb-retry]");
    assert.ok(retryButton, "retryable operational error must expose Retry button");
    assert.equal(placeholder.hidden, false, "placeholder must stay visible on error");

    failThumb = false;
    retryButton.click();
    await flushMicrotasks();
    assert.equal(stage.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(stage.querySelector("[data-sf-thumb-retry]") === null, true);
    const stageImage = stage.querySelector("img");
    assert.equal(stageImage?.src, "blob:null/inspector-ok");
    assert.equal(placeholder.hidden, true);
    binding.dispose();

    // Tier B preview rejects unsafe traversal coverRelativePath and caches valid results.
    const nomEntry = createEntry({ isNom: true, name: "note.nom", path: "docs/note.nom", sizeBytes: 256 });
    const preview1 = await service.inspectEntryPreview(nomEntry, "vault");
    assert.ok(preview1);
    assert.equal(preview1.coverRelativePath, null, "unsafe traversal coverRelativePath must be stripped");
    assert.deepEqual(preview1.excerptLines, ["Line 1", "Line 2"]);
    assert.equal(preview1.metadata.length, 1);

    const preview2 = await service.inspectEntryPreview(nomEntry, "vault");
    assert.equal(previewCalls, 1, "cached Tier B preview must avoid duplicate RPC");
    assert.deepEqual(preview2, preview1);

    service.clearCache();
    await service.inspectEntryPreview(nomEntry, "vault");
    assert.equal(previewCalls, 2, "clearCache must invalidate cached Tier B previews");

    service.dispose();
});

test("LRU overflow never revokes a newly settled thumbnail when existing entries are pinned, and trim/detach clears stale attributes", async () => {
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, trigger } = createFakeIntersectionObserverClass();
    const lifecycle = new AbortController();
    const releasedUrls = [];
    let sequence = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request() {
                    sequence += 1;
                    const url = `blob:null/overflow-${sequence}`;
                    return {
                        animated: true,
                        cacheHit: false,
                        contentType: "image/gif",
                        etag: `"${sequence}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 128,
                        sourceWidth: 128,
                        status: "ready",
                        url,
                        width: 64,
                    };
                },
            }),
        }),
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
        maxCacheEntries: 2,
    });

    // Pin 2 entries (reaching maxCacheEntries: 2), then settle a 3rd entry.
    const r1 = await service.requestThumbnail({ entry: createEntry({ name: "p1.gif", path: "p1.gif" }), mode: "vault", size: "md" });
    const r2 = await service.requestThumbnail({ entry: createEntry({ name: "p2.gif", path: "p2.gif" }), mode: "vault", size: "md" });
    const r3 = await service.requestThumbnail({ entry: createEntry({ name: "p3.gif", path: "p3.gif" }), mode: "vault", size: "md" });
    assert.equal(r3.status, "ready");
    assert.deepEqual(releasedUrls, [], "newly settled thumbnail must not be evicted before delivery");

    // Pane scope detach clears data-sf-thumb-* attributes and fires onDetach callback.
    let detachCount = 0;
    const scope = service.createPaneScope({ documentObject });
    const tile = documentObject.createElement("div");
    const img = documentObject.createElement("img");
    const placeholder = documentObject.createElement("div");
    tile.append(placeholder, img);
    scope.registerSlot({
        entry: createEntry({ name: "p1.gif", path: "p1.gif" }),
        imageElement: img,
        mode: "vault",
        onDetach: () => {
            detachCount += 1;
        },
        placeholderElement: placeholder,
        preserveAnimation: false,
        size: "md",
        tileElement: tile,
    });
    scope.observeAll();
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(tile.getAttribute("data-sf-thumb-animated"), "true");

    trigger(tile, false);
    assert.equal(detachCount, 1, "scrolling offscreen must invoke onDetach");
    assert.equal(tile.getAttribute("data-sf-thumb-state"), null);
    assert.equal(tile.getAttribute("data-sf-thumb-animated"), null);
    assert.equal(placeholder.hidden, false);

    // Inspector stage trimMemory and dispose clear data-sf-thumb-* attributes.
    const stage = documentObject.createElement("div");
    const stagePlaceholder = documentObject.createElement("span");
    stage.appendChild(stagePlaceholder);
    const binding = service.bindInspectorStage({
        documentObject,
        entry: createEntry({ name: "p1.gif", path: "p1.gif" }),
        mode: "vault",
        placeholderElement: stagePlaceholder,
        preserveAnimation: true,
        size: "lg",
        stageElement: stage,
        ui: STRATOMICON_UI,
    });
    await flushMicrotasks();
    assert.equal(stage.getAttribute("data-sf-thumb-state"), "ready");

    binding.trimMemory();
    assert.equal(stage.getAttribute("data-sf-thumb-state"), null);
    assert.equal(stage.getAttribute("data-sf-thumb-animated"), null);

    r1.release();
    r2.release();
    r3.release();
    binding.dispose();
    scope.dispose();
    service.dispose();
    assert.equal(releasedUrls.length, sequence, "dispose must revoke every allocated blob URL");
});

test("archive/folder previews retain up to 20 sample items, plugin_unloaded stays non-diagnostic, and trimMemory delegates to host context.thumbnails.trimMemory", async () => {
    const lifecycle = new AbortController();
    const warningEvents = [];
    let hostTrimCalls = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            previews: {
                async inspect({ target }) {
                    const lines = Array.from({ length: 24 }, (_, idx) => `item-${idx + 1}.txt`);
                    return {
                        animated: false,
                        coverRelativePath: null,
                        excerptLines: lines,
                        fileName: target.relativePath,
                        height: null,
                        kind: target.relativePath.endsWith(".zip") ? "archive" : "text",
                        metadata: [],
                        mimeType: target.relativePath.endsWith(".zip") ? "application/zip" : "text/plain",
                        sizeBytes: 1024,
                        thumbnailSupported: false,
                        title: target.relativePath,
                        width: null,
                    };
                },
            },
            thumbnails: createMockThumbnailsApi({
                async request() {
                    const err = new Error("Plugin sandbox is disposed.");
                    err.code = "plugin_unloaded";
                    throw err;
                },
                trimMemory() {
                    hostTrimCalls += 1;
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        logWarning(eventName, error) {
            warningEvents.push({ code: error?.code ?? "", eventName });
        },
    });

    const archivePreview = await service.inspectEntryPreview(
        createEntry({ name: "bundle.zip", path: "bundle.zip", sizeBytes: 1024 }),
        "vault"
    );
    assert.equal(archivePreview?.excerptLines.length, 20, "archive preview must retain up to 20 sample items");

    const textPreview = await service.inspectEntryPreview(
        createEntry({ name: "notes.txt", path: "notes.txt", sizeBytes: 1024 }),
        "vault"
    );
    assert.equal(textPreview?.excerptLines.length, 16, "text preview must bound excerpts to 16 lines");

    await assert.rejects(
        () => service.requestThumbnail({ entry: createEntry({ name: "a.png", path: "a.png" }), mode: "vault", size: "sm" }),
        (error) => error?.code === "plugin_unloaded"
    );
    assert.equal(warningEvents.length, 0, "plugin_unloaded teardown error must not log operational warning");

    service.trimMemory();
    assert.equal(hostTrimCalls, 1, "service.trimMemory must forward to host context.thumbnails.trimMemory");
    service.dispose();
});

test("isSafeThumbnailUrl allows Windows WebView2 stratomicon-plugin.localhost while rejecting credentials and forged hosts", () => {
    const allowed = [
        "http://stratomicon-plugin.localhost/api/thumbnails/vault/md/photo.png",
        "https://stratomicon-plugin.localhost/api/thumbnails/vault/lg/photo.png",
        "https://STRATOMICON-PLUGIN.LOCALHOST:8443/thumb.png",
    ];
    for (const candidate of allowed) {
        assert.equal(isSafeThumbnailUrl(candidate), true, `expected WebView2 host URL to be allowed: ${candidate}`);
    }

    const rejected = [
        "http://user:pass@stratomicon-plugin.localhost/thumb.png",
        "ftp://stratomicon-plugin.localhost/thumb.png",
        "https://evil.stratomicon-plugin.localhost/thumb.png",
        "https://stratomicon-plugin.localhost.evil.example/thumb.png",
    ];
    for (const candidate of rejected) {
        assert.equal(isSafeThumbnailUrl(candidate), false, `expected URL to be rejected: ${candidate}`);
    }
});

test("cacheBustToken is normalized once before cache keying and host RPC forwarding", async () => {
    const lifecycle = new AbortController();
    /** @type {Array<Record<string, unknown>>} */
    const capturedOptions = [];
    let rpcCount = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    rpcCount += 1;
                    capturedOptions.push({
                        hasCacheBustToken: Object.hasOwn(options, "cacheBustToken"),
                        cacheBustToken: options.cacheBustToken,
                    });
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${rpcCount}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url: `blob:null/bust-${rpcCount}`,
                        width: 64,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
    });

    const entry = createEntry({ name: "bust.png", path: "/home/stefan/bust.png" });

    // Empty, whitespace, NaN, Infinity, and non-primitive tokens normalize to null (omitted from RPC, shared cache key).
    const rEmpty = await service.requestThumbnail({ cacheBustToken: "", entry, mode: "system", size: "md" });
    const rSpaces = await service.requestThumbnail({ cacheBustToken: "   \t ", entry, mode: "system", size: "md" });
    const rNaN = await service.requestThumbnail({ cacheBustToken: Number.NaN, entry, mode: "system", size: "md" });
    const rInf = await service.requestThumbnail({
        cacheBustToken: Number.POSITIVE_INFINITY,
        entry,
        mode: "system",
        size: "md",
    });
    const rObj = await service.requestThumbnail({
        cacheBustToken: /** @type {any} */ ({ version: 1 }),
        entry,
        mode: "system",
        size: "md",
    });
    const rNone = await service.requestThumbnail({ entry, mode: "system", size: "md" });

    assert.equal(rpcCount, 1, "all invalid/empty cacheBustTokens must normalize to null and share one cache entry");
    assert.equal(capturedOptions[0].hasCacheBustToken, false, "normalized null cacheBustToken must not be forwarded");
    assert.equal(rSpaces.url, rEmpty.url);
    assert.equal(rNaN.url, rEmpty.url);
    assert.equal(rInf.url, rEmpty.url);
    assert.equal(rObj.url, rEmpty.url);
    assert.equal(rNone.url, rEmpty.url);
    for (const handle of [rEmpty, rSpaces, rNaN, rInf, rObj, rNone]) {
        handle.release();
    }

    // Trimmed non-empty string token normalizes consistently.
    const rTrimmedA = await service.requestThumbnail({ cacheBustToken: "  rev-7  ", entry, mode: "system", size: "md" });
    const rTrimmedB = await service.requestThumbnail({ cacheBustToken: "rev-7", entry, mode: "system", size: "md" });
    assert.equal(rpcCount, 2, "trimmed string cacheBustToken must deduplicate with canonical token");
    assert.equal(capturedOptions[1].cacheBustToken, "rev-7");
    assert.equal(rTrimmedB.url, rTrimmedA.url);
    rTrimmedA.release();
    rTrimmedB.release();

    // Overlong string token is clamped to 128 chars before keying and RPC forwarding.
    const longToken = `${"a".repeat(128)}extra-tail`;
    const rLongA = await service.requestThumbnail({ cacheBustToken: longToken, entry, mode: "system", size: "md" });
    const rLongB = await service.requestThumbnail({
        cacheBustToken: "a".repeat(128),
        entry,
        mode: "system",
        size: "md",
    });
    assert.equal(rpcCount, 3, "overlong string token must clamp to 128 chars before keying");
    assert.equal(capturedOptions[2].cacheBustToken, "a".repeat(128));
    assert.equal(rLongB.url, rLongA.url);
    rLongA.release();
    rLongB.release();

    // Finite number 0 is preserved as a distinct valid cache-bust token.
    const rZero = await service.requestThumbnail({ cacheBustToken: 0, entry, mode: "system", size: "md" });
    assert.equal(rpcCount, 4, "finite number 0 must remain a valid distinct cacheBustToken");
    assert.equal(capturedOptions[3].cacheBustToken, 0);
    rZero.release();

    service.dispose();
});

test("release() immediately evicts excess unreferenced cache entries when thumbnailCache exceeds maxCacheEntries", async () => {
    const lifecycle = new AbortController();
    /** @type {Array<string>} */
    const releasedUrls = [];
    let sequence = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request() {
                    sequence += 1;
                    const url = `blob:null/immediate-${sequence}`;
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${sequence}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url,
                        width: 64,
                    };
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        maxCacheEntries: 2,
    });

    const e1 = createEntry({ name: "e1.png", path: "/home/stefan/e1.png" });
    const e2 = createEntry({ name: "e2.png", path: "/home/stefan/e2.png" });
    const e3 = createEntry({ name: "e3.png", path: "/home/stefan/e3.png" });

    const r1 = await service.requestThumbnail({ entry: e1, mode: "system", size: "md" });
    const r2 = await service.requestThumbnail({ entry: e2, mode: "system", size: "md" });
    const r3 = await service.requestThumbnail({ entry: e3, mode: "system", size: "md" });
    assert.deepEqual(releasedUrls, [], "pinned entries must stay alive while referenced");

    // Releasing r1 drops its refCount to 0 while size (3) > maxCacheEntries (2) -> immediate eviction.
    r1.release();
    assert.deepEqual(
        releasedUrls,
        [r1.url],
        "release() must immediately evict and revoke excess unreferenced blob URLs"
    );

    // Releasing r2 brings size to 2 <= maxCacheEntries -> must stay cached until evicted or disposed.
    r2.release();
    assert.deepEqual(releasedUrls, [r1.url], "entries within maxCacheEntries must stay cached on release");

    const r2Cached = await service.requestThumbnail({ entry: e2, mode: "system", size: "md" });
    assert.equal(sequence, 3, "e2 must still hit cache");
    assert.equal(r2Cached.url, r2.url);

    r2Cached.release();
    r3.release();
    service.dispose();
    assert.equal(releasedUrls.length, 3);
});

test("cacheEpoch guards clearCache races across inflight thumbnails, inflight previews, and orphaned job disposal", async () => {
    const lifecycle = new AbortController();
    /** @type {Array<{ deferred: ReturnType<typeof createDeferred>, released: boolean, signal: AbortSignal }>} */
    const thumbCalls = [];
    /** @type {Array<ReturnType<typeof createDeferred>>} */
    const previewCalls = [];

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            previews: {
                inspect() {
                    const deferred = createDeferred();
                    previewCalls.push(deferred);
                    return deferred.promise;
                },
            },
            thumbnails: createMockThumbnailsApi({
                request(options) {
                    const deferred = createDeferred();
                    const callRecord = { deferred, released: false, signal: options.signal };
                    thumbCalls.push(callRecord);
                    options.signal?.addEventListener(
                        "abort",
                        () => {
                            const err = new Error("Aborted");
                            err.code = "aborted";
                            deferred.reject(err);
                        },
                        { once: true }
                    );
                    return deferred.promise;
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        maxConcurrent: 4,
    });

    const entry = createEntry({ name: "race.png", path: "/home/stefan/race.png" });

    // 1. clearCache disposes the previous host pool (aborting pre-clear inflight RPCs) and allocates a fresh pool.
    const preThumbPromise = service.requestThumbnail({ entry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, 1);

    service.clearCache();
    assert.equal(thumbCalls[0].signal.aborted, true, "clearCache must dispose prior pool and abort pre-clear inflight RPC");
    await assert.rejects(() => preThumbPromise, (error) => error?.code === "aborted");

    const postThumbPromiseA = service.requestThumbnail({ entry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, 2, "post-clear request must start fresh RPC in recreated pool");

    // Another post-clear waiter MUST dedup onto RPC #2 in the new pool.
    const postThumbPromiseB = service.requestThumbnail({ entry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, 2, "post-clear requests must singleflight dedup onto RPC #2");

    thumbCalls[1].deferred.resolve({
        animated: false,
        cacheHit: false,
        contentType: "image/png",
        etag: '"new"',
        height: 64,
        providerId: "os:linux:glycin",
        release() {
            thumbCalls[1].released = true;
        },
        sourceHeight: 64,
        sourceWidth: 64,
        status: "ready",
        url: "blob:null/fresh-post-clear",
        width: 64,
    });
    const [postA, postB] = await Promise.all([postThumbPromiseA, postThumbPromiseB]);
    assert.equal(postA.url, "blob:null/fresh-post-clear");
    assert.equal(postB.url, "blob:null/fresh-post-clear");
    postA.release();
    postB.release();

    // 2. Pre-clear Tier B preview request cannot delete post-clear inflight preview or pollute previewCache.
    const docEntry = createEntry({ isNom: true, name: "doc.nom", path: "docs/doc.nom", sizeBytes: 128 });
    const prePreviewPromise = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 1);

    service.clearCache();

    const postPreviewPromiseA = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 2, "post-clear preview must start a fresh RPC");

    // Pre-clear preview resolves first -> must not delete post-clear inflight preview or cache stale data.
    previewCalls[0].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Stale"],
        fileName: "doc.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 128,
        thumbnailSupported: false,
        title: "Stale title",
        width: null,
    });
    await prePreviewPromise;

    const postPreviewPromiseB = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 2, "pre-clear preview settlement must not delete post-clear inflight preview");

    previewCalls[1].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Fresh"],
        fileName: "doc.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 128,
        thumbnailSupported: false,
        title: "Fresh title",
        width: null,
    });
    const [freshPreviewA, freshPreviewB] = await Promise.all([postPreviewPromiseA, postPreviewPromiseB]);
    assert.equal(freshPreviewA?.title, "Fresh title");
    assert.equal(freshPreviewB?.title, "Fresh title");

    // Verify stale pre-clear preview does not populate previewCache even when no post-clear request was inflight.
    const soloEntry = createEntry({ isNom: true, name: "solo.nom", path: "docs/solo.nom", sizeBytes: 64 });
    const soloPrePromise = service.inspectEntryPreview(soloEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 3);
    service.clearCache();
    previewCalls[2].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Old"],
        fileName: "solo.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 64,
        thumbnailSupported: false,
        title: "Old solo",
        width: null,
    });
    await soloPrePromise;
    const soloFreshPromise = service.inspectEntryPreview(soloEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 4, "stale pre-clear preview must not populate previewCache");
    previewCalls[3].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["New"],
        fileName: "solo.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 64,
        thumbnailSupported: false,
        title: "New solo",
        width: null,
    });
    const soloFresh = await soloFreshPromise;
    assert.equal(soloFresh?.title, "New solo");

    // 3. Orphaned pre-clear thumbnail job is still tracked and aborted cleanly when service.dispose() runs.
    const orphanEntry = createEntry({ name: "orphan.png", path: "/home/stefan/orphan.png" });
    const orphanPromise = service.requestThumbnail({ entry: orphanEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    const orphanCall = thumbCalls.at(-1);
    assert.ok(orphanCall);
    service.clearCache();
    service.dispose();
    assert.equal(orphanCall.signal.aborted, true, "dispose must abort orphaned pre-clear thumbnail jobs");
    await assert.rejects(() => orphanPromise, (error) => error?.code === "aborted");
});

test("manual service.dispose() removes the abort listener registered on lifecycleSignal", () => {
    /** @type {Array<{ listener: unknown, type: string }>} */
    const added = [];
    /** @type {Array<{ listener: unknown, type: string }>} */
    const removed = [];
    const spySignal = /** @type {any} */ ({
        aborted: false,
        addEventListener(type, listener) {
            added.push({ listener, type });
        },
        removeEventListener(type, listener) {
            removed.push({ listener, type });
        },
    });

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({}),
        lifecycleSignal: spySignal,
    });
    assert.equal(added.length, 1);
    assert.equal(added[0].type, "abort");

    service.dispose();
    assert.equal(removed.length, 1, "dispose() must unregister abort listener from lifecycleSignal");
    assert.equal(removed[0].type, "abort");
    assert.ok(removed[0].listener === added[0].listener, "removed listener must match registered listener");
});

test("pane thumbnail scope handles observeAll while trimmed, late registerSlot with IntersectionObserver, and replacement slot teardown", async () => {
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, instances, trigger } = createFakeIntersectionObserverClass();
    const lifecycle = new AbortController();
    /** @type {Array<string>} */
    const releasedUrls = [];
    /** @type {Array<string>} */
    const requestedPaths = [];
    let rpcSeq = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    rpcSeq += 1;
                    requestedPaths.push(options.target.path);
                    const url = `blob:null/binding-${rpcSeq}`;
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${rpcSeq}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url,
                        width: 64,
                    };
                },
            }),
        }),
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
        maxCacheEntries: 1,
    });

    // 1. Calling observeAll() while trimmed must still start observation once restoreTrimmed() runs.
    const trimmedScope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
    });
    const trimmedTile = documentObject.createElement("div");
    const trimmedImg = documentObject.createElement("img");
    const trimmedPlaceholder = documentObject.createElement("span");
    trimmedTile.append(trimmedPlaceholder, trimmedImg);

    service.trimMemory();
    trimmedScope.registerSlot({
        entry: createEntry({ name: "trimmed.png", path: "/home/stefan/trimmed.png" }),
        imageElement: trimmedImg,
        mode: "system",
        placeholderElement: trimmedPlaceholder,
        size: "md",
        tileElement: trimmedTile,
    });
    trimmedScope.observeAll();
    assert.equal(instances.length, 0, "observeAll() while trimmed must not start observer immediately");
    assert.equal(rpcSeq, 0);

    service.restoreTrimmed();
    assert.equal(
        instances.length,
        1,
        "restoreTrimmed() must start observation when observeAll() was called while trimmed"
    );
    trigger(trimmedTile, true);
    await flushMicrotasks();
    assert.equal(trimmedImg.src, "blob:null/binding-1");
    trimmedScope.dispose();

    // 2. Calling observeAll() before any slots exist must still start IntersectionObserver on late registerSlot()
    //    instead of falling back to eager loading.
    const lateScope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
    });
    lateScope.observeAll();
    const instancesBeforeLateSlot = instances.length;

    const reusedTile = documentObject.createElement("div");
    const reusedImg = documentObject.createElement("img");
    const reusedPlaceholder = documentObject.createElement("span");
    reusedTile.append(reusedPlaceholder, reusedImg);
    let firstSlotDetached = 0;

    lateScope.registerSlot({
        entry: createEntry({ name: "first.png", path: "/home/stefan/first.png" }),
        imageElement: reusedImg,
        mode: "system",
        onDetach() {
            firstSlotDetached += 1;
        },
        placeholderElement: reusedPlaceholder,
        size: "md",
        tileElement: reusedTile,
    });

    await flushMicrotasks();
    assert.equal(
        instances.length,
        instancesBeforeLateSlot + 1,
        "late registerSlot() must start IntersectionObserver when available"
    );
    assert.equal(rpcSeq, 1, "late registerSlot() must wait for intersection instead of eager loading");

    trigger(reusedTile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 2);
    assert.equal(reusedImg.src, "blob:null/binding-2");
    assert.equal(requestedPaths.at(-1), "/home/stefan/first.png");

    // 3. Re-registering a replacement slot on the same observeTarget must detach and remove the prior slot.
    let secondSlotDetached = 0;
    lateScope.registerSlot({
        entry: createEntry({ name: "second.png", path: "/home/stefan/second.png" }),
        imageElement: reusedImg,
        mode: "system",
        onDetach() {
            secondSlotDetached += 1;
        },
        placeholderElement: reusedPlaceholder,
        size: "md",
        tileElement: reusedTile,
    });
    assert.equal(firstSlotDetached, 1, "replacing a slot on the same target must detach the prior slot");
    assert.equal(reusedImg.getAttribute("src"), null, "replaced slot must clear stale src before new load");
    assert.equal(reusedPlaceholder.hidden, false);

    trigger(reusedTile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 3);
    assert.equal(requestedPaths.at(-1), "/home/stefan/second.png");
    assert.equal(reusedImg.src, "blob:null/binding-3");
    assert.ok(
        releasedUrls.includes("blob:null/binding-2"),
        "replaced slot's released handle must allow old blob URL to be evicted"
    );

    lateScope.dispose();
    assert.equal(firstSlotDetached, 1, "removed prior slot must not be detached a second time on dispose");
    assert.equal(secondSlotDetached, 1, "active replacement slot must detach once on dispose");
    service.dispose();
});

test("extracted thumbnail policy and preview cache helpers enforce normalization and identity-checked error/abort races", async () => {
    // 1. Direct unit checks for extracted policy helpers and re-export parity.
    assert.equal(reexportedNormalizeCacheBustToken, normalizeCacheBustToken);
    assert.equal(normalizeCacheBustToken("  token-1  "), "token-1");
    assert.equal(normalizeCacheBustToken("z".repeat(200)), "z".repeat(128));
    assert.equal(normalizeCacheBustToken(0), 0);
    assert.equal(normalizeCacheBustToken(Number.NaN), null);
    assert.equal(normalizeCacheBustToken(Number.NEGATIVE_INFINITY), null);
    assert.equal(normalizeCacheBustToken("   "), null);
    assert.equal(normalizeCacheBustToken({}), null);
    assert.equal(
        buildThumbnailCacheKey("vault:a.png", createEntry({ sizeBytes: 10, modifiedAtMs: 20 }), "md", false, "  v1 "),
        "vault:a.png|10|20|md|static|bust:v1"
    );
    assert.equal(
        buildThumbnailCacheKey("vault:a.png", createEntry({ sizeBytes: 10, modifiedAtMs: 20 }), "md", false, Number.NaN),
        "vault:a.png|10|20|md|static"
    );
    assert.equal(
        buildPreviewCacheKey({ kind: "vault", relativePath: "docs/a.nom" }, createEntry({ sizeBytes: 10, modifiedAtMs: 20 })),
        "vault:docs/a.nom|10|20|file"
    );
    assert.equal(normalizeFilePreview(null), null);
    assert.equal(normalizeFilePreview({ kind: "unknown", coverRelativePath: "../bad.png" })?.kind, "binary");
    assert.equal(normalizeFilePreview({ kind: "unknown", coverRelativePath: "../bad.png" })?.coverRelativePath, null);

    // 2. Pre-clear thumbnail error, waiter abort, and preview rejection must NOT delete post-clear inflight entries.
    const lifecycle = new AbortController();
    /** @type {Array<{ deferred: ReturnType<typeof createDeferred>, signal: AbortSignal }>} */
    const thumbCalls = [];
    /** @type {Array<ReturnType<typeof createDeferred>>} */
    const previewCalls = [];

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            previews: {
                inspect() {
                    const deferred = createDeferred();
                    previewCalls.push(deferred);
                    return deferred.promise;
                },
            },
            thumbnails: createMockThumbnailsApi({
                request(options) {
                    const deferred = createDeferred();
                    thumbCalls.push({ deferred, signal: options.signal });
                    options.signal?.addEventListener(
                        "abort",
                        () => {
                            const err = new Error("Aborted");
                            err.code = "aborted";
                            deferred.reject(err);
                        },
                        { once: true }
                    );
                    return deferred.promise;
                },
            }),
        }),
        lifecycleSignal: lifecycle.signal,
        maxConcurrent: 4,
    });

    const errEntry = createEntry({ name: "err-race.png", path: "/home/stefan/err-race.png" });
    const preErrPromise = service.requestThumbnail({ entry: errEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    service.clearCache();
    await assert.rejects(() => preErrPromise, (error) => error?.code === "aborted");

    const postErrPromiseA = service.requestThumbnail({ entry: errEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, 2);

    // Joining post-clear request must dedup onto RPC #2 cleanly after pre-clear pool disposal.
    const postErrPromiseB = service.requestThumbnail({ entry: errEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, 2, "post-clear requests must dedup onto recreated pool job");

    thumbCalls[1].deferred.resolve({
        animated: false,
        cacheHit: false,
        contentType: "image/png",
        etag: '"ok"',
        height: 64,
        providerId: "os:linux:glycin",
        release() {},
        sourceHeight: 64,
        sourceWidth: 64,
        status: "ready",
        url: "blob:null/post-err-ok",
        width: 64,
    });
    const [okA, okB] = await Promise.all([postErrPromiseA, postErrPromiseB]);
    assert.equal(okA.url, "blob:null/post-err-ok");
    assert.equal(okB.url, "blob:null/post-err-ok");
    okA.release();
    okB.release();

    // Pre-clear waiter abort must NOT delete post-clear inflight job either.
    const abortEntry = createEntry({ name: "abort-race.png", path: "/home/stefan/abort-race.png" });
    const preAbortController = new AbortController();
    const preAbortPromise = service.requestThumbnail({
        entry: abortEntry,
        mode: "system",
        signal: preAbortController.signal,
        size: "md",
    });
    await flushMicrotasks();
    service.clearCache();

    const postAbortPromiseA = service.requestThumbnail({ entry: abortEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    const countBeforeAbort = thumbCalls.length;
    preAbortController.abort();
    await assert.rejects(() => preAbortPromise, (error) => error?.code === "aborted");

    const postAbortPromiseB = service.requestThumbnail({ entry: abortEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(thumbCalls.length, countBeforeAbort, "pre-clear cancelWaiter must not evict post-clear inflight job");

    thumbCalls.at(-1).deferred.resolve({
        animated: false,
        cacheHit: false,
        contentType: "image/png",
        etag: '"ok2"',
        height: 64,
        providerId: "os:linux:glycin",
        release() {},
        sourceHeight: 64,
        sourceWidth: 64,
        status: "ready",
        url: "blob:null/post-abort-ok",
        width: 64,
    });
    const [abA, abB] = await Promise.all([postAbortPromiseA, postAbortPromiseB]);
    assert.equal(abA.url, "blob:null/post-abort-ok");
    assert.equal(abB.url, "blob:null/post-abort-ok");
    abA.release();
    abB.release();

    // Pre-clear preview rejection must NOT delete post-clear inflight preview.
    const docEntry = createEntry({ isNom: true, name: "rej.nom", path: "docs/rej.nom", sizeBytes: 42 });
    const prePrevPromise = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    service.clearCache();
    const postPrevA = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 2);

    previewCalls[0].reject(new Error("Stale preview failure"));
    assert.equal(await prePrevPromise, null);

    const postPrevB = service.inspectEntryPreview(docEntry, "vault");
    await flushMicrotasks();
    assert.equal(previewCalls.length, 2, "pre-clear preview rejection must not delete post-clear inflight preview");

    previewCalls[1].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Recovered"],
        fileName: "rej.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 42,
        thumbnailSupported: false,
        title: "Recovered",
        width: null,
    });
    const [pA, pB] = await Promise.all([postPrevA, postPrevB]);
    assert.equal(pA?.title, "Recovered");
    assert.equal(pB?.title, "Recovered");

    // 3. Replacing an inflight pane slot on the same observeTarget aborts the previous RPC.
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, trigger } = createFakeIntersectionObserverClass();
    const scope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
    });
    const tile = documentObject.createElement("div");
    const img = documentObject.createElement("img");
    const placeholder = documentObject.createElement("span");
    tile.append(placeholder, img);

    scope.registerSlot({
        entry: createEntry({ name: "inflight-old.png", path: "/home/stefan/inflight-old.png" }),
        imageElement: img,
        mode: "system",
        placeholderElement: placeholder,
        size: "md",
        tileElement: tile,
    });
    scope.observeAll();
    trigger(tile, true);
    await flushMicrotasks();
    const oldSlotCall = thumbCalls.at(-1);
    assert.equal(oldSlotCall.signal.aborted, false);

    scope.registerSlot({
        entry: createEntry({ name: "inflight-new.png", path: "/home/stefan/inflight-new.png" }),
        imageElement: img,
        mode: "system",
        placeholderElement: placeholder,
        size: "md",
        tileElement: tile,
    });
    assert.equal(oldSlotCall.signal.aborted, true, "replacing an inflight slot must abort its host request");

    scope.dispose();
    service.dispose();
});

test("PaneThumbnailScope.unregisterSlot unobserves targets, releases acquired URLs, aborts inflight requests, and prevents restore re-observation", async () => {
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, instances, trigger } = createFakeIntersectionObserverClass();
    const lifecycle = new AbortController();
    const releasedUrls = [];
    const inflightByPath = new Map();
    let seq = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                request(options) {
                    const targetPath = options.target.path;
                    seq += 1;
                    const url = `blob:null/unreg-${seq}`;
                    if (targetPath.endsWith("slow.png")) {
                        const deferred = createDeferred();
                        inflightByPath.set(targetPath, { deferred, signal: options.signal });
                        options.signal?.addEventListener(
                            "abort",
                            () => {
                                const err = new Error("Aborted");
                                err.code = "aborted";
                                deferred.reject(err);
                            },
                            { once: true }
                        );
                        return deferred.promise;
                    }
                    return Promise.resolve({
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"${seq}"`,
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {
                            releasedUrls.push(url);
                        },
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url,
                        width: 64,
                    });
                },
            }),
        }),
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
        maxCacheEntries: 1,
    });

    const scope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
    });
    assert.equal(typeof scope.unregisterSlot, "function", "PaneThumbnailScope must expose unregisterSlot");

    const tileA = documentObject.createElement("div");
    const imgA = documentObject.createElement("img");
    const placeholderA = documentObject.createElement("span");
    tileA.append(placeholderA, imgA);

    const tileB = documentObject.createElement("div");
    const imgB = documentObject.createElement("img");
    const placeholderB = documentObject.createElement("span");
    tileB.append(placeholderB, imgB);

    const tileC = documentObject.createElement("div");
    const imgC = documentObject.createElement("img");
    const placeholderC = documentObject.createElement("span");
    tileC.append(placeholderC, imgC);

    let detachCountA = 0;
    scope.registerSlot({
        entry: createEntry({ name: "fast.png", path: "/home/stefan/fast.png" }),
        imageElement: imgA,
        mode: "system",
        onDetach: () => {
            detachCountA += 1;
        },
        placeholderElement: placeholderA,
        size: "md",
        tileElement: tileA,
    });
    scope.registerSlot({
        entry: createEntry({ name: "slow.png", path: "/home/stefan/slow.png" }),
        imageElement: imgB,
        mode: "system",
        placeholderElement: placeholderB,
        size: "md",
        tileElement: tileB,
    });
    scope.registerSlot({
        entry: createEntry({ name: "evictor.png", path: "/home/stefan/evictor.png" }),
        imageElement: imgC,
        mode: "system",
        placeholderElement: placeholderC,
        size: "md",
        tileElement: tileC,
    });

    scope.observeAll();
    const initialObserver = instances[0];
    assert.equal(initialObserver.observed.has(tileA), true);
    assert.equal(initialObserver.observed.has(tileB), true);

    // Resolve tileA and keep tileB inflight.
    trigger(tileA, true);
    trigger(tileB, true);
    await flushMicrotasks();
    assert.equal(imgA.src, "blob:null/unreg-1");
    assert.equal(imgA.hidden, false);
    assert.equal(placeholderA.hidden, true);
    assert.equal(inflightByPath.get("/home/stefan/slow.png")?.signal.aborted, false);

    // Unregister resolved tileA -> unobserved, detached, URL refCount released so LRU can evict it.
    scope.unregisterSlot(tileA);
    assert.equal(initialObserver.observed.has(tileA), false, "unregisterSlot must unobserve tileA");
    assert.equal(imgA.getAttribute("src"), null);
    assert.equal(imgA.hidden, true);
    assert.equal(placeholderA.hidden, false);
    assert.equal(tileA.getAttribute("data-sf-thumb-state"), null);
    assert.equal(detachCountA, 1);

    // Load tileC with maxCacheEntries=1 -> evicts tileA's URL because unregisterSlot released its reference.
    trigger(tileC, true);
    await flushMicrotasks();
    assert.deepEqual(releasedUrls, ["blob:null/unreg-1"], "released slot URL must become eligible for LRU eviction");

    // Unregister inflight tileB -> unobserves and aborts inflight host request.
    scope.unregisterSlot(tileB);
    assert.equal(initialObserver.observed.has(tileB), false, "unregisterSlot must unobserve tileB");
    assert.equal(inflightByPath.get("/home/stefan/slow.png")?.signal.aborted, true, "unregisterSlot must abort inflight request");

    // Repeating unregisterSlot or passing null is a safe no-op.
    scope.unregisterSlot(tileA);
    scope.unregisterSlot(null);

    // trimMemory -> restoreTrimmed must only re-observe surviving slot tileC, not unregistered tileA/tileB.
    service.trimMemory();
    service.restoreTrimmed();
    const restoredObserver = instances.at(-1);
    assert.equal(restoredObserver.observed.has(tileA), false, "unregistered tileA must not be re-observed");
    assert.equal(restoredObserver.observed.has(tileB), false, "unregistered tileB must not be re-observed");
    assert.equal(restoredObserver.observed.has(tileC), true, "surviving tileC must remain observed");

    scope.dispose();
    service.dispose();
});

test("restoreTrimmed({ requireVisible: true }) gates reload on connected non-hidden non-inert thumbnail containers", async () => {
    const documentObject = new MockDocument();
    const lifecycle = new AbortController();
    const { FakeIntersectionObserver, instances, trigger } = createFakeIntersectionObserverClass();
    let rpcSeq = 0;

    const service = createExplorerThumbnailService({
        context: {
            thumbnails: createMockThumbnailsApi({
                async request() {
                    rpcSeq += 1;
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: `"vis-${rpcSeq}"`,
                        height: 64,
                        providerId: "native",
                        release() {},
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url: `blob:null/vis-${rpcSeq}`,
                        width: 64,
                    };
                },
            }),
        },
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
    });

    // 1. Inspector stage inside a hidden drawer container must stay trimmed until unhidden and connected.
    const drawerShell = documentObject.createElement("div");
    const stageElement = documentObject.createElement("div");
    const stagePlaceholder = documentObject.createElement("div");
    stageElement.appendChild(stagePlaceholder);
    drawerShell.appendChild(stageElement);
    documentObject.body.appendChild(drawerShell);

    const inspectorBinding = service.bindInspectorStage({
        documentObject,
        entry: createEntry({ name: "hero.png", path: "/home/stefan/hero.png" }),
        mode: "system",
        placeholderElement: stagePlaceholder,
        size: "lg",
        stageElement,
    });
    await flushMicrotasks();
    assert.equal(rpcSeq, 1);

    // Pane scope mounted inside a tile container.
    const tileWrapper = documentObject.createElement("div");
    const scrollContainer = documentObject.createElement("div");
    const tile = documentObject.createElement("div");
    const img = documentObject.createElement("img");
    const placeholder = documentObject.createElement("span");
    tile.append(placeholder, img);
    scrollContainer.appendChild(tile);
    tileWrapper.appendChild(scrollContainer);
    documentObject.body.appendChild(tileWrapper);

    const paneScope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        scrollContainer,
    });
    paneScope.registerSlot({
        entry: createEntry({ name: "card.png", path: "/home/stefan/card.png" }),
        imageElement: img,
        mode: "system",
        placeholderElement: placeholder,
        size: "md",
        tileElement: tile,
    });
    paneScope.observeAll();
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 2);

    // Trim memory, then hide drawer via [hidden] and background tile via .is-hidden-tile.
    service.trimMemory();
    const observersBeforeHiddenRestore = instances.length;
    drawerShell.hidden = true;
    tileWrapper.classList.add("is-hidden-tile");
    service.restoreTrimmed({ requireVisible: true });
    await flushMicrotasks();
    assert.equal(rpcSeq, 2, "hidden inspector stage must not reload on visibility restore");
    assert.equal(
        instances.length,
        observersBeforeHiddenRestore,
        "hidden tile pane scope must not re-observe on visibility restore"
    );

    // Verify aria-hidden="true", inert, and detached containers also stay trimmed.
    drawerShell.hidden = false;
    drawerShell.setAttribute("aria-hidden", "true");
    tileWrapper.classList.remove("is-hidden-tile");
    tileWrapper.setAttribute("inert", "");
    service.restoreTrimmed({ requireVisible: true });
    await flushMicrotasks();
    assert.equal(rpcSeq, 2, "aria-hidden inspector stage must stay trimmed");
    assert.equal(instances.length, observersBeforeHiddenRestore, "inert pane scope must stay trimmed");

    drawerShell.removeAttribute("aria-hidden");
    drawerShell.remove();
    tileWrapper.removeAttribute("inert");
    tileWrapper.remove();
    service.restoreTrimmed({ requireVisible: true });
    await flushMicrotasks();
    assert.equal(rpcSeq, 2, "detached inspector stage must stay trimmed");
    assert.equal(instances.length, observersBeforeHiddenRestore, "detached pane scope must stay trimmed");

    // Reconnecting visible containers allows restoreTrimmed({ requireVisible: true }) to reload both cleanly.
    documentObject.body.append(drawerShell, tileWrapper);
    service.restoreTrimmed({ requireVisible: true });
    await flushMicrotasks();
    assert.equal(rpcSeq, 3, "visible connected inspector stage must reload once restored");
    assert.equal(
        instances.length,
        observersBeforeHiddenRestore + 1,
        "visible connected pane scope must re-observe once restored"
    );
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 4, "restored pane slot must reload when intersecting");

    inspectorBinding.dispose();
    paneScope.dispose();
    service.dispose();
});

test("thumbnail service composes lifecycleSignal with caller signal and releases stale-epoch handles after clearCache", async () => {
    const lifecycle = new AbortController();
    const requestAbort = new AbortController();
    const observedSignals = [];
    const pendingResolvers = [];
    let staleHandleReleased = false;

    const context = {
        thumbnails: {
            createPool() {
                return {
                    acquire(_request, options) {
                        observedSignals.push(options?.signal ?? null);
                        return new Promise((resolve) => {
                            pendingResolvers.push(resolve);
                        });
                    },
                    dispose() {},
                    trimMemory() {},
                };
            },
            trimMemory() {},
        },
    };
    const service = createExplorerThumbnailService({
        context,
        lifecycleSignal: lifecycle.signal,
    });
    const entry = createEntry({ name: "stale.png", path: "/home/stefan/stale.png" });

    // 1. Custom pool that resolves a handle AFTER clearCache must have that handle released and reject as aborted.
    const stalePromise = service.requestThumbnail({
        entry,
        mode: "system",
        signal: requestAbort.signal,
        size: "md",
    });
    await flushMicrotasks();
    assert.equal(observedSignals.length, 1);
    assert.equal(observedSignals[0] !== null, true, "pool.acquire must receive composed signal");
    assert.equal(observedSignals[0].aborted, false);

    service.clearCache();
    pendingResolvers[0]({
        key: "stale",
        release() {
            staleHandleReleased = true;
        },
        result: {
            animated: false,
            cacheHit: false,
            contentType: "image/png",
            etag: '"stale"',
            height: 64,
            providerId: "os:linux:glycin",
            release() {},
            sourceHeight: 64,
            sourceWidth: 64,
            status: "ready",
            url: "blob:null/stale-epoch",
            width: 64,
        },
        url: "blob:null/stale-epoch",
    });
    await assert.rejects(() => stalePromise, (error) => error?.code === "aborted");
    assert.equal(staleHandleReleased, true, "stale-epoch resolved handle must be released before throwing aborted");

    // 2. Aborting lifecycleSignal aborts the composed signal propagated to pool.acquire.
    const livePromise = service.requestThumbnail({
        entry,
        mode: "system",
        signal: requestAbort.signal,
        size: "md",
    });
    await flushMicrotasks();
    assert.equal(observedSignals.length, 2);
    assert.equal(observedSignals[1].aborted, false);
    lifecycle.abort();
    assert.equal(observedSignals[1].aborted, true, "aborting lifecycleSignal must abort composed acquire signal");
    pendingResolvers[1](null);
    await assert.rejects(() => livePromise, (error) => error?.code === "aborted");

    service.dispose();
});

test("requestThumbnail rejects symlinks, Trash items, directories, and tilde paths before pool acquire, and enforces tightened blob origin matrix", async (t) => {
    const lifecycle = new AbortController();
    t.after(() => lifecycle.abort());
    let acquireCalls = 0;

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: {
                createPool() {
                    return {
                        async acquire() {
                            acquireCalls += 1;
                            return null;
                        },
                        dispose() {},
                        trimMemory() {},
                    };
                },
                trimMemory() {},
            },
        }),
        lifecycleSignal: lifecycle.signal,
    });

    const rejectedRequests = [
        { entry: createEntry({ isSymlink: true, name: "link.png", path: "/home/stefan/link.png" }), mode: "system" },
        { entry: createEntry({ name: "gone.png", path: "/home/stefan/gone.png", trashId: "t-1" }), mode: "system" },
        { entry: createEntry({ isDir: true, name: "folder", path: "/home/stefan/folder" }), mode: "system" },
        { entry: createEntry({ name: "home.png", path: "~/home.png" }), mode: "system" },
        { entry: createEntry({ name: "home", path: "~" }), mode: "system" },
        { entry: createEntry({ name: "win.png", path: "~\\win.png" }), mode: "system" },
    ];
    for (const req of rejectedRequests) {
        const res = await service.requestThumbnail(/** @type {any} */ ({ ...req, size: "md" }));
        assert.equal(res.status, "unsupported", `expected unsupported for ${req.entry.path}`);
    }
    assert.equal(acquireCalls, 0, "symlink/Trash/dir/tilde requests must short-circuit before activePool.acquire");
    service.dispose();

    // Tightened blob: URL origin allowlist matrix.
    const allowedBlobs = [
        "blob:null/ok",
        "blob:https://localhost/1234-5678",
        "blob:http://127.0.0.1:3847/1234-5678",
        "blob:stratomicon-plugin://localhost/1234-5678",
        "blob:nodedata:12345678-1234-1234-1234-1234567890ab",
    ];
    for (const candidate of allowedBlobs) {
        assert.equal(isSafeThumbnailUrl(candidate), true, `expected safe blob URL: ${candidate}`);
    }
    const rejectedBlobs = [
        "blob:https://evil.com/x",
        "blob:http://192.168.1.5/x",
        "blob:https://user:pass@localhost/x",
        "blob:null/",
        "blob:https://localhost",
        "blob:https://localhost/",
        "blob:javascript:alert(1)",
        "blob:null/bad space",
    ];
    for (const candidate of rejectedBlobs) {
        assert.equal(isSafeThumbnailUrl(candidate), false, `expected rejected blob URL: ${candidate}`);
    }
});

test("in-flight thumbnail error/unsupported and preview inspect promises settling after trimMemory() do not repopulate cleared caches", async (t) => {
    const lifecycle = new AbortController();
    t.after(() => lifecycle.abort());
    /** @type {Array<ReturnType<typeof createDeferred>>} */
    const previewDeferreds = [];
    /** @type {Array<ReturnType<typeof createDeferred>>} */
    const acquireDeferreds = [];
    const loggedWarnings = [];

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            previews: {
                inspect() {
                    const deferred = createDeferred();
                    previewDeferreds.push(deferred);
                    return deferred.promise;
                },
            },
            thumbnails: {
                createPool() {
                    return {
                        acquire() {
                            const deferred = createDeferred();
                            acquireDeferreds.push(deferred);
                            return deferred.promise;
                        },
                        dispose() {},
                        trimMemory() {},
                    };
                },
                trimMemory() {},
            },
        }),
        lifecycleSignal: lifecycle.signal,
        logWarning: (eventName, error) => loggedWarnings.push({ code: error?.code, eventName }),
    });

    const docEntry = createEntry({ isNom: true, name: "note.nom", path: "docs/note.nom", sizeBytes: 128 });
    const unsupEntry = createEntry({ name: "unsup.png", path: "/home/stefan/unsup.png" });
    const errEntry = createEntry({ name: "err.png", path: "/home/stefan/err.png" });

    // Start in-flight preview, unsupported thumbnail, and failing thumbnail BEFORE trimMemory().
    const prePreview = service.inspectEntryPreview(docEntry, "vault");
    const preUnsup = service.requestThumbnail({ entry: unsupEntry, mode: "system", size: "md" });
    const preErr = service.requestThumbnail({ entry: errEntry, mode: "system", size: "md" });
    await flushMicrotasks();
    assert.equal(previewDeferreds.length, 1);
    assert.equal(acquireDeferreds.length, 2);

    // Trim memory while all three promises are in-flight.
    service.trimMemory();

    // Settle all three pre-trim promises.
    previewDeferreds[0].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Pre-trim"],
        fileName: "note.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 128,
        thumbnailSupported: false,
        title: "Pre-trim",
        width: null,
    });
    acquireDeferreds[0].resolve(null);
    acquireDeferreds[1].reject(Object.assign(new Error("Timed out"), { code: "thumbnail_timeout" }));

    assert.equal((await prePreview)?.title, "Pre-trim");
    assert.equal((await preUnsup).status, "unsupported");
    await assert.rejects(() => preErr, (error) => error?.code === "thumbnail_timeout");
    assert.equal(loggedWarnings.length, 0, "pre-trim error settling after trimMemory must not repopulate loggedErrorKeys");

    // Subsequent calls MUST NOT hit stale previewCache, unsupportedCache, or errorCache.
    const postPreview = service.inspectEntryPreview(docEntry, "vault");
    const postUnsup = service.requestThumbnail({ entry: unsupEntry, mode: "system", size: "md" });
    const postErr = service.requestThumbnail({ entry: errEntry, mode: "system", size: "md" });
    await flushMicrotasks();

    assert.equal(previewDeferreds.length, 2, "post-trim inspectEntryPreview must miss cleared previewCache");
    assert.equal(acquireDeferreds.length, 4, "post-trim requests must miss cleared unsupportedCache and errorCache");

    previewDeferreds[1].resolve({
        animated: false,
        coverRelativePath: null,
        excerptLines: ["Post-trim"],
        fileName: "note.nom",
        height: null,
        kind: "document",
        metadata: [],
        mimeType: "text/plain",
        sizeBytes: 128,
        thumbnailSupported: false,
        title: "Post-trim",
        width: null,
    });
    acquireDeferreds[2].resolve(null);
    acquireDeferreds[3].resolve(null);
    assert.equal((await postPreview)?.title, "Post-trim");
    assert.equal((await postUnsup).status, "unsupported");
    assert.equal((await postErr).status, "unsupported");

    service.dispose();
});

test("clearErrorCache({ retryMounted: false }) defers pane slot retries until retryErroredSlots() while default clearErrorCache() retries immediately", async (t) => {
    const lifecycle = new AbortController();
    t.after(() => lifecycle.abort());
    const documentObject = new MockDocument();
    const { FakeIntersectionObserver, trigger } = createFakeIntersectionObserverClass();
    let shouldFail = true;
    /** @type {Array<string>} */
    const requestedPaths = [];

    const service = createExplorerThumbnailService({
        context: /** @type {any} */ ({
            thumbnails: createMockThumbnailsApi({
                async request(options) {
                    requestedPaths.push(options.target.path);
                    if (shouldFail) {
                        throw Object.assign(new Error("Transient failure"), { code: "thumbnail_timeout" });
                    }
                    return {
                        animated: false,
                        cacheHit: false,
                        contentType: "image/png",
                        etag: '"recovered"',
                        height: 64,
                        providerId: "os:linux:glycin",
                        release() {},
                        sourceHeight: 64,
                        sourceWidth: 64,
                        status: "ready",
                        url: "blob:null/recovered-thumb",
                        width: 64,
                    };
                },
            }),
        }),
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
        lifecycleSignal: lifecycle.signal,
    });

    assert.equal(typeof service.retryErroredSlots, "function", "service must expose retryErroredSlots()");

    const scope = service.createPaneScope({
        documentObject,
        globalObject: { IntersectionObserver: FakeIntersectionObserver },
    });
    const tile = documentObject.createElement("div");
    const img = documentObject.createElement("img");
    const placeholder = documentObject.createElement("span");
    tile.append(placeholder, img);
    const entry = createEntry({ name: "flaky.png", path: "/home/stefan/flaky.png" });

    scope.registerSlot({
        entry,
        imageElement: img,
        mode: "system",
        placeholderElement: placeholder,
        size: "md",
        tileElement: tile,
    });
    scope.observeAll();
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "error");
    assert.deepEqual(requestedPaths, ["/home/stefan/flaky.png"]);

    // 1. clearErrorCache({ retryMounted: false }) clears errorCache WITHOUT retrying mounted errored slots.
    service.clearErrorCache({ retryMounted: false });
    await flushMicrotasks();
    assert.deepEqual(
        requestedPaths,
        ["/home/stefan/flaky.png"],
        "clearErrorCache({ retryMounted: false }) must not trigger retry RPCs on currently mounted errored slots"
    );
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "error");

    // 2. Explicit retryErroredSlots() re-observes mounted errored slots; when intersecting, retry succeeds.
    shouldFail = false;
    service.retryErroredSlots();
    trigger(tile, true);
    await flushMicrotasks();
    assert.deepEqual(requestedPaths, ["/home/stefan/flaky.png", "/home/stefan/flaky.png"]);
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "ready");

    // 3. Default clearErrorCache() (no options) preserves retryMounted: true behavior for standalone callers.
    shouldFail = true;
    const secondTile = documentObject.createElement("div");
    const secondImg = documentObject.createElement("img");
    const secondPlaceholder = documentObject.createElement("span");
    secondTile.append(secondPlaceholder, secondImg);
    scope.registerSlot({
        entry: createEntry({ name: "second.png", path: "/home/stefan/second.png" }),
        imageElement: secondImg,
        mode: "system",
        placeholderElement: secondPlaceholder,
        size: "md",
        tileElement: secondTile,
    });
    trigger(secondTile, true);
    await flushMicrotasks();
    assert.equal(secondTile.getAttribute("data-sf-thumb-state"), "error");

    shouldFail = false;
    service.clearErrorCache();
    trigger(secondTile, true);
    await flushMicrotasks();
    assert.equal(secondTile.getAttribute("data-sf-thumb-state"), "ready");

    scope.dispose();
    service.dispose();
});
