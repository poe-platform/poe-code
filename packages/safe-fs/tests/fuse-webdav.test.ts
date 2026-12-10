import assert from "node:assert/strict";
import { test } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { MockDav, multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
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
