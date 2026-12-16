import { afterEach, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const baseUrl = "https://example.test/dav/";
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function fixture() {
  const mock = new MockDav();
  mock.files.set("/dir", null);
  mock.files.set("/dir/file", bytes("needle"));
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch, requestStreamSupport: true });
  return { mock, fs };
}

it("seeds child lookup attributes from depth-1 and reuses warm listings", async () => {
  const { mock, fs } = fixture();
  try {
    await readFuseDirectory(fs, "/dir");
    mock.requests.length = 0;
    expect((await statFusePath(fs, "/dir/file")).size).toBe(6n);
    await readFuseDirectory(fs, "/dir");
    expect(mock.requests.every(r => r.headers.get("Depth") === "0" && new URL(r.url).pathname !== "/dav/dir/file")).toBe(true);
    mock.requests.length = 0;
    expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes("needle"));
    expect(mock.requests.filter(r => new URL(r.url).pathname === "/dav/dir/file").map(r => r.init.method)).toEqual(["GET"]);
  } finally { await fs.destroy(); }
});

it("expires metadata and listing snapshots after one second", async () => {
  const { mock, fs } = fixture();
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await readFuseDirectory(fs, "/dir");
    mock.files.set("/dir/file", bytes("new content"));
    mock.files.set("/dir/added", bytes("new"));
    expect((await statFusePath(fs, "/dir/file")).size).toBe(6n);
    now += 1001;
    expect((await statFusePath(fs, "/dir/file")).size).toBe(11n);
    expect((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["added", "file"]);
  } finally { await fs.destroy(); }
});

it("invalidates listings and attributes on writes and subtree renames", async () => {
  const { fs } = fixture();
  try {
    await readFuseDirectory(fs, "/");
    await readFuseDirectory(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", bytes("edited"));
    expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes("edited"));
    await renameFusePath(fs, "/dir", "/renamed");
    await expect(statFusePath(fs, "/dir/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(fs, "/renamed/file")).toEqual(bytes("edited"));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["renamed"]);
  } finally { await fs.destroy(); }
});

it("keeps caches private to each mount and credential set", async () => {
  const { mock, fs } = fixture();
  const peer = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch, headers: { Authorization: "Bearer peer" } });
  try {
    await readFuseDirectory(fs, "/dir");
    mock.files.set("/dir/file", bytes("peer content"));
    mock.requests.length = 0;
    expect((await statFusePath(peer, "/dir/file")).size).toBe(12n);
    expect(mock.requests.length).toBeGreaterThan(0);
    expect(mock.requests.every(request => request.headers.get("Authorization") === "Bearer peer")).toBe(true);
  } finally { await fs.destroy(); await peer.destroy(); }
});

it("coalesces duplicate metadata requests without sharing caller cancellation", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("needle"));
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  let requests = 0;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    if (new URL(url).pathname === "/dav/") return mock.fetch(url, init);
    requests++;
    await gate;
    return mock.fetch(url, init);
  } });
  const canceled = new AbortController();
  try {
    const left = fs.lookup(fs.root, bytes("file"), { signal: canceled.signal }).catch(error => error);
    const right = fs.lookup(fs.root, bytes("file"));
    await vi.waitFor(() => expect(requests).toBe(1));
    canceled.abort(new Error("stop first caller"));
    finish();
    expect(await left).toBeInstanceOf(Error);
    expect((await right).attr.size).toBe(6n);
    expect(requests).toBe(1);
  } finally { finish(); await fs.destroy(); }
});

it("does not repopulate invalidated metadata from an older in-flight response", async () => {
  const mock = new MockDav();
  mock.files.set("/dir", null);
  mock.files.set("/dir/file", bytes("needle"));
  let finish!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  let held = false;
  const fs = createWebDavFuseFileSystem({ baseUrl, requestStreamSupport: true, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (!held && new Headers(init.headers).get("Depth") === "1") {
      held = true; started(); await gate;
    }
    return response;
  } });
  try {
    const listing = readFuseDirectory(fs, "/dir");
    await ready;
    await writeFuseFile(fs, "/dir/file", bytes("changed size"));
    finish();
    await listing;
    expect((await statFusePath(fs, "/dir/file")).size).toBe(12n);
  } finally { finish(); await fs.destroy(); }
});

it("cancels shared metadata I/O when the last caller leaves and permits retry", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("needle"));
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let signal: AbortSignal | undefined;
  let requests = 0;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    if (new URL(url).pathname === "/dav/") return mock.fetch(url, init);
    if (++requests === 1) {
      signal = init.signal!;
      started();
      await new Promise<void>((resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    }
    return mock.fetch(url, init);
  } });
  const caller = new AbortController();
  try {
    const pending = fs.lookup(fs.root, bytes("file"), { signal: caller.signal }).catch(error => error);
    await ready;
    caller.abort();
    await pending;
    // Scoped FUSE returns cancellation before the provider's cleanup settles.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(signal?.aborted).toBe(true);
    expect((await fs.lookup(fs.root, bytes("file"))).attr.size).toBe(6n);
    expect(requests).toBe(2);
  } finally { await fs.destroy(); }
});

it("invalidates metadata even when a mutation's acknowledgement is lost", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("needle"));
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (init.method === "DELETE") throw new Error("connection lost after delete");
    return response;
  } });
  try {
    await readFuseDirectory(fs, "/");
    await expect(fs.unlink!(fs.root, bytes("file"))).rejects.toMatchObject({ code: "EIO" });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("keeps each coalesced caller's deadline independent", async () => {
  vi.useFakeTimers();
  const mock = new MockDav();
  mock.files.set("/file", bytes("needle"));
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  let signal: AbortSignal | undefined;
  const fs = createWebDavFuseFileSystem({ baseUrl, timeoutMs: 20, fetch: async (url, init) => {
    if (new URL(url).pathname === "/dav/") return mock.fetch(url, init);
    signal = init.signal!;
    await gate;
    return mock.fetch(url, init);
  } });
  try {
    const first = fs.lookup(fs.root, bytes("file")).catch(error => error);
    await vi.advanceTimersByTimeAsync(10);
    const second = fs.lookup(fs.root, bytes("file"));
    await vi.advanceTimersByTimeAsync(10);
    expect(await first).toMatchObject({ code: "ETIMEDOUT" });
    expect(signal?.aborted).toBe(false);
    finish();
    expect((await second).attr.size).toBe(6n);
    expect(mock.requests.filter(r => new URL(r.url).pathname === "/dav/file")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { finish(); await fs.destroy(); }
});

it("rejects stale content validators and refreshes metadata on retry", async () => {
  const { fs, mock } = fixture();
  try {
    await readFuseDirectory(fs, "/dir");
    mock.files.set("/dir/file", bytes("external edit"));
    await expect(readFuseFile(fs, "/dir/file")).rejects.toMatchObject({ code: "EAGAIN" });
    expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes("external edit"));
  } finally { await fs.destroy(); }
});

it("does not overwrite fresh listing attributes with an older depth-0 response", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("old"));
  let finish!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  let held = false;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (!held && new URL(url).pathname === "/dav/file" && new Headers(init.headers).get("Depth") === "0") {
      held = true; started(); await gate;
    }
    return response;
  } });
  try {
    const older = fs.lookup(fs.root, bytes("file"));
    await ready;
    mock.files.set("/file", bytes("new content"));
    await readFuseDirectory(fs, "/");
    expect((await fs.lookup(fs.root, bytes("file"))).attr.size).toBe(11n);
    finish();
    await older;
    expect((await fs.lookup(fs.root, bytes("file"))).attr.size).toBe(11n);
  } finally { finish(); await fs.destroy(); }
});

it("evicts disappeared children when an expired listing is refreshed", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("needle"));
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch });
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    await readFuseDirectory(fs, "/");
    now += 1001;
    expect((await statFusePath(fs, "/file")).size).toBe(6n);
    mock.files.delete("/file");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); }
});

it("does not overwrite fresh child attributes with an older depth-1 response", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("old"));
  let finish!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  let held = false;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (!held && new Headers(init.headers).get("Depth") === "1") {
      held = true; started(); await gate;
    }
    return response;
  } });
  try {
    const older = readFuseDirectory(fs, "/");
    await ready;
    mock.files.set("/file", bytes("new content"));
    expect((await statFusePath(fs, "/file")).size).toBe(11n);
    finish();
    await older;
    expect((await statFusePath(fs, "/file")).size).toBe(11n);
  } finally { finish(); await fs.destroy(); }
});

it("does not restore a deleted child's attributes from an older depth-0 response", async () => {
  const mock = new MockDav();
  mock.files.set("/file", bytes("old"));
  let finish!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  let held = false;
  const fs = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (!held && new URL(url).pathname === "/dav/file" && new Headers(init.headers).get("Depth") === "0") {
      held = true; started(); await gate;
    }
    return response;
  } });
  try {
    const older = fs.lookup(fs.root, bytes("file"));
    await ready;
    mock.files.delete("/file");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    finish();
    await older;
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { finish(); await fs.destroy(); }
});
