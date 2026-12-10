import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseRevision } from "../src/contracts/fuse.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const [name, code] of [["missing", "ENOENT"], ["file", "ENOTDIR"]]) test(`WebDAV atomic rmdir rejects ${name} before invoking the host`, async () => {
  const server = new MockDav();
  server.files.set("/file", bytes("keep"));
  let calls = 0;
  const baseUrl = "https://example.test/dav/";
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: server.fetch, atomicEmptyDirectory: {
    namespaceUrl: baseUrl,
    async removeEmptyDirectory(request) {
      calls++;
      return { operation: request.operation, namespaceUrl: request.namespaceUrl, path: request.path, outcome: "removed" };
    },
  } });
  try {
    await assert.rejects(fs.rmdir!(fs.root, bytes(name!)), { code });
    assert.equal(calls, 0);
    assert.deepEqual(server.files.get("/file"), bytes("keep"));
    assert.ok(server.requests.every(request => request.init.method === "PROPFIND"));
  } finally { await fs.destroy(); }
});

for (const versioned of [false, true]) for (const populated of [false, true]) test(`WebDAV recursive removal keeps sibling prefixes: populated=${populated}, validator=${versioned}`, async () => {
  const server = new MockDav();
  if (!versioned) {
    const etag = server.etag.bind(server);
    server.etag = path => server.files.get(path) === null ? undefined : etag(path);
  }
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
  try {
    await mkdirFusePath(fs, "/tree");
    await mkdirFusePath(fs, "/tree-other");
    await writeFuseFile(fs, "/tree-other/keep", bytes("keep"));
    if (populated) {
      await mkdirFusePath(fs, "/tree/nested");
      await writeFuseFile(fs, "/tree/nested/file", bytes("remove"));
    }
    const before = server.requests.length;
    await removeFusePath(fs, "/tree", { recursive: true });
    assert.equal(server.files.has("/tree"), false);
    assert.ok([...server.files.keys()].every(path => !path.startsWith("/tree/")));
    assert.deepEqual(await readFuseFile(fs, "/tree-other/keep"), bytes("keep"));
    const deletions = server.requests.slice(before).filter(request => request.init.method === "DELETE");
    assert.equal(deletions.length, 1);
    assert.equal(new URL(deletions[0]!.url).pathname, "/dav/tree/");
    assert.equal(deletions[0]!.headers.has("If-Match"), versioned);
  } finally { await fs.destroy(); }
});

test("WebDAV recursive deletion detaches retained descendants and does not claim atomic tree removal", async () => {
  const server = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
  try {
    await mkdirFusePath(fs, "/tree/nested", { recursive: true });
    const tree = await fs.lookup(fs.root, bytes("tree"));
    const nested = await fs.lookup(tree.ino, bytes("nested"));
    try {
      assert.equal(tree.attr.recursiveRemoval, true);
      assert.equal(tree.attr.treeRemoval, false);
      await removeFusePath(fs, "/tree", { recursive: true });
      await mkdirFusePath(fs, "/tree/nested", { recursive: true });
      await assert.rejects(fs.mkdir!(nested.ino, bytes("stale"), 0o777), { code: "ENOENT" });
      assert.equal(server.files.has("/tree/nested/stale"), false);
    } finally { await fs.forget(nested.ino, 1); await fs.forget(tree.ino, 1); }
  } finally { await fs.destroy(); }
});

test("WebDAV recursive deletion sends the fresh collection validator and preserves a conflicting collection", async () => {
  const server = new MockDav();
  let generation = '"before"';
  const etag = server.etag.bind(server);
  server.etag = path => path === "/tree" ? generation : etag(path);
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: (url, init) => {
    if (init.method === "DELETE") generation = '"after"';
    return server.fetch(url, init);
  } });
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/file", bytes("keep"));
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), { code: "EAGAIN" });
    assert.deepEqual(server.files.get("/tree/file"), bytes("keep"));
    const deletions = server.requests.filter(request => request.init.method === "DELETE");
    assert.equal(deletions.length, 1);
    assert.equal(deletions[0]!.headers.get("If-Match"), '"before"');
  } finally { await fs.destroy(); }
});

test("WebDAV recursive removal refuses conditional guards and receipts before requests", async () => {
  const server = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
  try {
    for (const options of [{ expected: {} as FuseRevision }, { returnReceipt: true as const }, { entries: [] }, { ancestors: [{ parent: fs.root, name: bytes("tree"), ino: fs.root }] }]) {
      await assert.rejects(fs.removeRecursive!(fs.root, bytes("tree"), options), { code: "ENOTSUP" });
    }
    assert.equal(server.requests.length, 0);
  } finally { await fs.destroy(); }
});

test("WebDAV recursive support preserves strict empty-only rmdir and nonrecursive removal", async () => {
  const server = new MockDav();
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
  try {
    await mkdirFusePath(fs, "/empty");
    await mkdirFusePath(fs, "/full");
    await writeFuseFile(fs, "/full/keep", bytes("keep"));
    await assert.rejects(rmdirFusePath(fs, "/empty"), { code: "ENOTSUP" });
    await assert.rejects(rmdirFusePath(fs, "/full"), { code: "ENOTEMPTY" });
    await assert.rejects(removeFusePath(fs, "/full"), { code: "EISDIR" });
    assert.equal(server.requests.filter(request => request.init.method === "DELETE").length, 0);
    assert.deepEqual(server.files.get("/full/keep"), bytes("keep"));
  } finally { await fs.destroy(); }
});
