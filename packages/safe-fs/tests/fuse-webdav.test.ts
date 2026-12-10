import assert from "node:assert/strict";
import { test } from "vitest";
import { createNodeFsBridge } from "@poe-code/safe-fs/node";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { MockDav, multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
for (const path of ["/", "/directory"]) test(`WebDAV lookup rechecks revoked parent authority at ${path}`, async () => {
    const mock = new MockDav();
    mock.files.set("/directory", null);
    mock.files.set(path === "/" ? "/file" : "/directory/file", bytes("data"));
    let revoked = false;
    const requested: string[] = [];
    const parentUrl = path === "/" ? "/dav/" : `/dav${path}`;
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
        const pathname = new URL(url).pathname;
        requested.push(pathname);
        return revoked && pathname === parentUrl ? new Response(null, { status: 403 }) : mock.fetch(url, init);
    } });
    try {
        const parent = path === "/" ? fs.root : (await fs.lookup(fs.root, bytes("directory"))).ino;
        await fs.getattr(parent);
        requested.length = 0;
        revoked = true;
        await assert.rejects(fs.lookup(parent, bytes("file")), { code: "EACCES" });
        assert.deepEqual(requested, [parentUrl]);
        if (parent !== fs.root) await fs.forget(parent, 1);
    } finally { await fs.destroy(); }
});
test("WebDAV lookup rejects a cached parent that is now a nondirectory", async () => {
    const mock = new MockDav();
    mock.files.set("/directory", null);
    mock.files.set("/directory/file", bytes("child"));
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
    try {
        const parent = await fs.lookup(fs.root, bytes("directory"));
        mock.files.set("/directory", bytes("replacement"));
        await assert.rejects(fs.lookup(parent.ino, bytes("file")), { code: "ENOTDIR" });
        await fs.forget(parent.ino, 1);
    } finally { await fs.destroy(); }
});
test("WebDAV lookup validates an unobserved root before traversing a child", async () => {
    const requested: string[] = [];
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async url => {
        const path = new URL(url).pathname;
        requested.push(path);
        return xmlResponse(multistatus(resource(path, false, 1)));
    } });
    try {
        await assert.rejects(fs.lookup(fs.root, bytes("child")), { code: "ENOTDIR" });
        assert.deepEqual(requested, ["/dav/"]);
    } finally { await fs.destroy(); }
});
test("WebDAV FUSE reads an unversioned acquired response without reopening its URL", async () => {
    let gets = 0, current = "first";
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
            const path = new URL(url).pathname;
            if (init.method === "PROPFIND")
                return xmlResponse(multistatus(resource(path, path === "/dav/", path === "/dav/" ? 0 : 5)));
            gets++;
            return new Response(current);
        } });
    assert.ok(fs);
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    assert.equal((await fs.fileInfo!(file.ino, file.fh)).seekable, false);
    assert.equal(text(await fs.read(file.ino, file.fh, 0n, 2)), "fi");
    current = "other";
    assert.equal(text(await fs.read(file.ino, file.fh, 2n, 8)), "rst");
    assert.equal((await fs.read(file.ino, file.fh, 5n, 1)).length, 0);
    assert.equal(gets, 1);
    await assert.rejects(fs.read(file.ino, file.fh, 0n, 1), { code: "ESPIPE" });
    await fs.destroy();
});
test("WebDAV FUSE creates, writes and appends through transport without pathname facade calls", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    assert.ok(fs);
    await writeFuseFile(fs, "/file", bytes("hello"));
    const file = await openFuseFile(fs, "/file", { flag: "a", access: "readwrite" });
    await fs.append!(file.ino, file.fh, bytes("!"));
    await file.release();
    assert.equal(text(await readFuseFile(fs, "/file", { maxBytes: 100 })), "hello!");
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "wx" }), { code: "EEXIST" });
    await fs.destroy();
});
test("WebDAV append publishes all chunks once when PUT omits a validator", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    const input = new Uint8Array(131073).fill(7);
    try {
        await writeFuseFile(fs, "/new", input, { flag: "ax" });
        assert.deepEqual(await readFuseFile(fs, "/new"), input);
        assert.equal(server.requests.filter(request => request.init.method === "PUT").length, 1);
    } finally { await fs.destroy(); }
});
test("WebDAV staged append preserves a replacement and discards producer failures", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    server.files.set("/file", bytes("original"));
    const file = await openFuseFile(fs, "/file", { flag: "a", writeOperation: "append" });
    try {
        await fs.append!(file.ino, file.fh, bytes("suffix"));
        server.files.set("/file", bytes("replacement"));
        await assert.rejects(fs.flush!(file.ino, file.fh), { code: "EAGAIN" });
        assert.deepEqual(server.files.get("/file"), bytes("replacement"));
        const reason = new Error("producer failed");
        async function* input() { yield bytes("partial"); throw reason; }
        await assert.rejects(writeFuseFile(fs, "/absent", input(), { flag: "a" }), error => error === reason);
        assert.equal(server.files.has("/absent"), false);
    } finally { await file.release({ discard: true }); await fs.destroy(); }
});
test("WebDAV append release creates empty files and retains only proven write authority", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    const empty = await openFuseFile(fs, "/empty", { flag: "ax" });
    await empty.release();
    assert.deepEqual(server.files.get("/empty"), new Uint8Array());
    const discarded = await openFuseFile(fs, "/discarded", { flag: "ax" });
    await discarded.release({ discard: true });
    assert.equal(server.files.has("/discarded"), false);
    const file = await openFuseFile(fs, "/file", { flag: "ax", access: "readwrite" });
    try {
        await fs.append!(file.ino, file.fh, bytes("value"));
        assert.equal((await fs.getattr(file.ino, file.fh)).size, 5n);
        assert.equal((await fs.setattr!(file.ino, { size: 3n }, file.fh)).size, 3n);
        assert.equal(server.files.has("/file"), false);
        await fs.flush!(file.ino, file.fh);
        const requests = server.requests.length;
        await assert.rejects(fs.append!(file.ino, file.fh, bytes("suffix")), { code: "ENOTSUP" });
        assert.equal(server.requests.length, requests);
        assert.deepEqual(server.files.get("/file"), bytes("val"));
        assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 20), bytes("val"));
    } finally { await file.release(); await fs.destroy(); }
});
test("WebDAV FUSE directory pages and namespace changes use direct DAV requests", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    assert.ok(fs);
    const dir = await fs.mkdir!(fs.root, bytes("dir"), 0o777);
    await writeFuseFile(fs, "/dir/file", bytes("data"));
    const dh = await fs.opendir(dir.ino);
    const page = await fs.readdir(dir.ino, dh, 0n, 1);
    assert.deepEqual(page.entries.map(entry => text(entry.name)), ["file"]);
    assert.deepEqual(await fs.readdir(dir.ino, dh, 0n, 1), page);
    await fs.rename!(dir.ino, bytes("file"), dir.ino, bytes("renamed"));
    assert.equal(text(await readFuseFile(fs, "/dir/renamed", { maxBytes: 100 })), "data");
    await fs.unlink!(dir.ino, bytes("renamed"));
    assert.equal(server.files.has("/dir/renamed"), false);
    await fs.destroy();
});
test("WebDAV FUSE publication compares the destination at the server after streaming", async () => {
    const server = new MockDav();
    server.files.set("/file", bytes("old"));
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch, requestStreamSupport: true });
    assert.ok(fs);
    const entry = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
        yield bytes("new");
        server.files.set("/file", bytes("raced"));
    })(), { expected: entry.attr.revision! }), { code: "EAGAIN" });
    assert.equal(text(server.files.get("/file")!), "raced");
    await fs.destroy();
});
test("WebDAV refuses unsupported cleanup and guarded create before requests or producers", async () => {
    let requested = false, acquired = false;
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async () => { requested = true; throw new Error("unexpected request"); } });
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", ownCleanup: true }), { code: "ENOTSUP" });
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", expected: null }), { code: "ENOTSUP" });
    await assert.rejects(fs.publish!(fs.root, bytes("file"), { async *[Symbol.asyncIterator]() { acquired = true; yield bytes("data"); } }, { expected: null, ownCleanup: true }), { code: "ENOTSUP" });
    assert.equal(requested, false);
    assert.equal(acquired, false);
    await fs.destroy();
});

test("WebDAV compound writes retain their validator through truncate and chunks", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    server.files.set("/file", bytes("original"));
    const tag = server.etag("/file");
    const file = await openFuseFile(fs, "/file", { flag: "w", writeOperation: "write" });
    try {
        assert.equal((await fs.fileInfo!(file.ino, file.fh)).publication, "conditional");
        assert.deepEqual(server.files.get("/file"), bytes("original"));
        await fs.write!(file.ino, file.fh, 0n, bytes("new"));
        await fs.write!(file.ino, file.fh, 3n, bytes(" bytes"));
        assert.equal(server.requests.filter(request => request.init.method === "PUT").length, 0);
        await fs.flush!(file.ino, file.fh);
        assert.deepEqual(server.files.get("/file"), bytes("new bytes"));
        const puts = server.requests.filter(request => request.init.method === "PUT");
        assert.equal(puts.length, 1);
        assert.equal(puts[0]!.headers.get("If-Match"), tag);
        const before = server.requests.length;
        await assert.rejects(fs.write!(file.ino, file.fh, 0n, bytes("again")), { code: "ENOTSUP" });
        assert.equal(server.requests.length, before);
    } finally { await file.release({ discard: true }); await fs.destroy(); }
});

test("WebDAV whole-file replacement succeeds when PUT omits ETag while raw open still truncates", async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    try {
        await writeFuseFile(fs, "/file", bytes("old"));
        const before = server.requests.length, tag = server.etag("/file");
        const replacement = new Uint8Array(131073).fill(42);
        await writeFuseFile(fs, "/file", replacement);
        assert.deepEqual(server.files.get("/file"), replacement);
        const puts = server.requests.slice(before).filter(request => request.init.method === "PUT");
        assert.equal(puts.length, 1);
        assert.equal(puts[0]!.headers.get("If-Match"), tag);
        const raw = await openFuseFile(fs, "/file", { flag: "w" });
        try { assert.deepEqual(server.files.get("/file"), new Uint8Array()); }
        finally { await raw.release(); }
    } finally { await fs.destroy(); }
});

for (const failure of ["producer", "abort"] as const) test("WebDAV compound write discards private bytes after " + failure, async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    const controller = new AbortController(), reason = new Error(failure);
    server.files.set("/file", bytes("original"));
    async function* input() {
        yield bytes("partial");
        if (failure === "abort") controller.abort(reason);
        else throw reason;
    }
    try {
        await assert.rejects(writeFuseFile(fs, "/file", input(), { signal: controller.signal }), error => error === reason);
        assert.deepEqual(server.files.get("/file"), bytes("original"));
        assert.equal(server.requests.filter(request => request.init.method === "PUT").length, 0);
    } finally { await fs.destroy(); }
});

for (const exclusive of [false, true]) for (const failure of ["read", "abort"] as const) test("WebDAV copy discards staged output after " + failure + ", exclusive=" + exclusive, async () => {
    const server = new MockDav(), fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
    server.files.set("/source", bytes("source"));
    if (!exclusive) server.files.set("/target", bytes("original"));
    const controller = new AbortController();
    const reason = new Error("source failed"), read = fs.read.bind(fs), release = fs.release.bind(fs);
    const discarded: boolean[] = [];
    let released!: () => void;
    const cleanup = new Promise<void>(resolve => { released = resolve; });
    fs.read = async (...args) => {
        if (args[2] !== 0n) { if (failure === "abort") controller.abort(reason); throw reason; }
        return read(...args);
    };
    fs.release = async (ino, fh, options) => {
        await release(ino, fh, options);
        discarded.push(options?.discard === true);
        if (discarded.length === 2) released();
    };
    try {
        await assert.rejects(createNodeFsBridge(fs, { signal: controller.signal }).copyFile("/source", "/target", exclusive ? 1 : 0), error => failure === "read" ? error === reason
            : error instanceof Error && error.name === "AbortError" && "code" in error && error.code === "ABORT_ERR");
        await cleanup;
        assert.deepEqual(server.files.get("/target"), exclusive ? undefined : bytes("original"));
        assert.deepEqual(server.files.get("/source"), bytes("source"));
        assert.equal(server.requests.filter(request => request.init.method === "PUT").length, 0);
        assert.deepEqual(discarded.sort(), [false, true]);
    } finally { await fs.destroy(); }
});

test("WebDAV exclusive copy publishes once and preserves a writer after its acknowledgement", async () => {
    const server = new MockDav();
    server.files.set("/source", bytes("source"));
    const winner = bytes("winner");
    let puts = 0;
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
        const response = await server.fetch(url, init);
        if (init.method === "PUT") {
            puts++;
            assert.equal(new Headers(init.headers).get("If-None-Match"), "*");
            assert.deepEqual(server.files.get("/target"), bytes("source"));
            server.files.set("/target", winner);
        }
        return response;
    } });
    try {
        await createNodeFsBridge(fs).copyFile("/source", "/target", 1);
        assert.equal(puts, 1);
        assert.deepEqual(server.files.get("/target"), winner);
        assert.deepEqual(server.files.get("/source"), bytes("source"));
    } finally { await fs.destroy(); }
});
