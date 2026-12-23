import { expect, test, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { createWebDavFuseFileSystem, type WebDavFuseOptions } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const query = { text: "needle", caseSensitive: true, limit: 10 };

test("search routes retained directories through mounts, readonly and quota scopes", async () => {
  const root = createMemoryFuseFileSystem(), provider = createMemoryFuseFileSystem();
  await mkdirFusePath(provider, "/docs");
  const search = vi.fn<NonNullable<FuseFileSystem["searchCandidates"]>>(async (_ino, request, options) => {
    expect(request).toEqual(query);
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    return { paths: [bytes("nested/file.txt")], complete: false };
  });
  provider.searchCandidates = search;
  const mounted = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/remote", core: provider, readOnly: true },
  ]);
  const readonly = createReadOnlyFuseFileSystem(mounted);
  const fs = createQuotaFuseFileSystem(readonly, { maxOpenFiles: 4 });
  const directory = await resolveFusePath(fs, "/remote/docs");
  try {
    expect(await fs.searchCandidates!(directory.ino, query)).toEqual({ paths: [bytes("nested/file.txt")], complete: false });
    expect(search).toHaveBeenCalledTimes(1);
    await expect(fs.searchCandidates!({} as never, query)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(search).toHaveBeenCalledTimes(1);
  } finally {
    await directory.forget(); await fs.destroy(); await readonly.destroy(); await mounted.destroy();
    await provider.destroy(); await root.destroy();
  }
  await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "EBADF" });
});

test("search never crosses a nested mount boundary or exposes overlay lower candidates", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const search = vi.fn(async () => ({ paths: [bytes("hidden")], complete: true }));
  lower.searchCandidates = search;
  const mounted = createMountFuseFileSystem([
    { path: "/", core: lower, readOnly: false },
    { path: "/nested/deep", core: upper, readOnly: false },
  ]);
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await expect(mounted.searchCandidates!(mounted.root, query)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(overlay.searchCandidates).toBeUndefined();
    expect(search).not.toHaveBeenCalled();
  } finally { await overlay.destroy(); await mounted.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("search capability stays absent without a supporting provider", async () => {
  const fs = createMemoryFuseFileSystem();
  const scoped = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  const mounted = createMountFuseFileSystem([{ path: "/", core: scoped, readOnly: false }]);
  expect(scoped.searchCandidates).toBeUndefined();
  expect(mounted.searchCandidates).toBeUndefined();
  await mounted.destroy(); await scoped.destroy(); await fs.destroy();
});

test("scoped searches enforce bounded normalized results and preserve raw byte names", async () => {
  const backing = createMemoryFuseFileSystem();
  let result = { paths: [new Uint8Array([255])], complete: true };
  backing.searchCandidates = async () => result;
  const fs = scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
  try {
    expect(await fs.searchCandidates!(fs.root, query)).toEqual(result);
    for (const path of ["", "/outside", "../outside", "a/../b", "a/./b", "a//b", "a/", "a\0b"]) {
      result = { paths: [bytes(path)], complete: true };
      await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "EIO" });
    }
    result = { paths: [bytes("a"), bytes("b")], complete: false };
    await expect(fs.searchCandidates!(fs.root, { ...query, limit: 1 })).rejects.toMatchObject({ code: "EIO" });
    result = { paths: [bytes("a"), bytes("a")], complete: false };
    await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "EIO" });
    for (const limit of [-1, Infinity, 0.5, NaN]) {
      await expect(fs.searchCandidates!(fs.root, { ...query, limit })).rejects.toMatchObject({ code: "EINVAL" });
    }
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("search cancellation reaches the provider and destruction drains admitted work", async () => {
  const backing = createMemoryFuseFileSystem(), abort = new AbortController();
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  backing.searchCandidates = async (_ino, _query, options) => {
    started();
    await new Promise<void>(resolve => { finish = resolve; });
    options?.signal?.throwIfAborted();
    return { paths: [], complete: true };
  };
  const fs = scopeFuseFileSystem(backing, () => {}, abort.signal);
  const pending = fs.searchCandidates!(fs.root, query);
  await entered;
  let closed = false;
  const closing = fs.destroy().then(() => { closed = true; });
  await Promise.resolve();
  expect(closed).toBe(false);
  const reason = new Error("cancel search");
  abort.abort(reason); finish();
  await expect(pending).rejects.toBe(reason);
  await closing; await backing.destroy();
});

test("WebDAV search is scoped to its retained directory and never fetches candidate content", async () => {
  const mock = new MockDav();
  mock.files.set("/docs", null);
  const search = vi.fn<NonNullable<WebDavFuseOptions["searchCandidates"]>>(async (path, request, options) => {
    expect(path).toBe("/docs"); expect(request).toEqual(query);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return { paths: [bytes("file")], complete: false };
  });
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch, searchCandidates: search });
  const directory = await fs.lookup(fs.root, bytes("docs"));
  try {
    mock.requests.length = 0;
    expect(await fs.searchCandidates!(directory.ino, query)).toEqual({ paths: [bytes("file")], complete: false });
    expect(mock.requests.map(request => request.init.method)).toEqual(["PROPFIND"]);
    expect(search).toHaveBeenCalledTimes(1);
  } finally { await fs.forget(directory.ino, 1); await fs.destroy(); }
});

test("device views forward search only below unprojected directories", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/docs");
  const search = vi.fn(async () => ({ paths: [bytes("file")], complete: true }));
  backing.searchCandidates = search;
  const fs = createDeviceFuseFileSystem(backing);
  const directory = await resolveFusePath(fs, "/docs");
  try {
    expect(await fs.searchCandidates!(directory.ino, query)).toEqual({ paths: [bytes("file")], complete: true });
    await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(search).toHaveBeenCalledTimes(1);
  } finally { await directory.forget(); await fs.destroy(); await backing.destroy(); }
});

test("WebDAV configured timeout cancels its search callback", async () => {
  vi.useFakeTimers();
  const mock = new MockDav();
  const abort = new AbortController();
  let callbackSignal: AbortSignal | undefined;
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch, timeoutMs: 25,
    searchCandidates: async (_path, _query, options) => {
      callbackSignal = options.signal;
      started();
      return new Promise((_resolve, reject) => {
        options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true });
      });
    } });
  try {
    const pending = fs.searchCandidates!(fs.root, query, { signal: abort.signal }).catch(error => error);
    await entered;
    await vi.advanceTimersByTimeAsync(25);
    expect(callbackSignal?.aborted).toBe(true);
    expect(await pending).toMatchObject({ name: "TimeoutError" });
  } finally { abort.abort(); vi.useRealTimers(); await fs.destroy(); }
});

test("WebDAV search rechecks revoked directory authority before provider dispatch", async () => {
  const mock = new MockDav();
  let revoked = false;
  const search = vi.fn(async () => ({ paths: [], complete: false }));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", searchCandidates: search,
    fetch: (url, init) => revoked ? Promise.resolve(new Response(null, { status: 403 })) : mock.fetch(url, init) });
  try {
    await fs.getattr(fs.root); revoked = true;
    await expect(fs.searchCandidates!(fs.root, query)).rejects.toMatchObject({ code: "EACCES" });
    expect(search).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});
