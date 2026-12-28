// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import { MockDocument } from "./helpers/mock_dom.mjs";
import { STRATOMICON_UI } from "./helpers/stratomicon_ui.mjs";
import {
    createExplorerThumbnailService,
    formatThumbnailErrorSummary,
    isPreviewInspectableEntry,
    isRetryableThumbnailError,
    isSafeThumbnailUrl,
    isThumbnailEligibleEntry,
    resolveThumbnailTarget,
} from "../ui/file_browser_thumbnails.js";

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
            thumbnails: {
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
            },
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
        url: "blob:thumb-1",
        width: 192,
    });
    const r1b = await p1b;
    assert.equal(r1b.status, "ready");
    assert.equal(r1b.url, "blob:thumb-1");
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
            url: `blob:${key}`,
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
            thumbnails: {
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
                    const url = `blob:thumb-${rpcCalls}`;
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
            },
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
            thumbnails: {
                async request(options) {
                    rpcSeq += 1;
                    const url = `blob:pane-${rpcSeq}`;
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
            },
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
    assert.equal(img.src, "blob:pane-1");
    assert.equal(img.hidden, false);
    assert.equal(placeholder.hidden, true);
    assert.equal(tile.getAttribute("data-sf-thumb-state"), "ready");
    assert.equal(tile.getAttribute("data-sf-thumb-animated"), "true");

    // trimMemory detaches src, restores placeholder, and revokes blob URLs.
    service.trimMemory();
    assert.equal(img.getAttribute("src"), null);
    assert.equal(img.hidden, true);
    assert.equal(placeholder.hidden, false);
    assert.deepEqual(releasedUrls, ["blob:pane-1"]);

    // Returning to visible re-observes and reloads thumbnail cleanly.
    service.restoreTrimmed();
    trigger(tile, true);
    await flushMicrotasks();
    assert.equal(rpcSeq, 2);
    assert.equal(img.src, "blob:pane-2");
    assert.equal(img.hidden, false);

    scope.dispose();
    assert.equal(instances.every((item) => item.disconnected), true);
    service.dispose();
    assert.deepEqual(releasedUrls, ["blob:pane-1", "blob:pane-2"]);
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
            thumbnails: {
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
                        url: "blob:inspector-ok",
                        width: 384,
                    };
                },
            },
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
    assert.equal(stage.querySelector("img")?.src, "blob:inspector-ok");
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
            thumbnails: {
                async request() {
                    sequence += 1;
                    const url = `blob:overflow-${sequence}`;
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
            },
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
            thumbnails: {
                async request() {
                    const err = new Error("Plugin sandbox is disposed.");
                    err.code = "plugin_unloaded";
                    throw err;
                },
                trimMemory() {
                    hostTrimCalls += 1;
                },
            },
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
