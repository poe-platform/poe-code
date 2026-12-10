import { accessFusePath, statFusePath } from '@poe-code/safe-fs/core';
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

afterEach(() => { vi.useRealTimers(); });

describe("WebDAV native access admission", () => {
  it.each([2, 3, 6, 7])("refuses unsupported write permission checks for mask %s", async mask => {
    const mock = new MockDav();
    mock.files.set("/directory", null);
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch });
    await expect(accessFusePath(remote, "/directory", mask)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(mock.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
  });

  it.each(["file", "directory"])("checks live %s read authorization after metadata succeeds", async type => {
    const mock = new MockDav();
    mock.files.set("/entry", type === "file" ? new Uint8Array([1]) : null);
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/",
      fetch: async (url, init) => init?.method === "GET" || new Headers(init?.headers).get("Depth") === "1"
        ? new Response(null, { status: 403 }) : mock.fetch(url, init),
    });
    await expect(accessFusePath(remote, "/entry", 0)).resolves.toBeUndefined();
    await expect(accessFusePath(remote, "/entry", 4)).rejects.toMatchObject({ code: "EACCES" });
  });

  it.each([1, 5])("preserves mode %s cancellation after native lookup fulfillment", async mode => {
    const mock = new MockDav();
    mock.files.set("/directory", null);
    const caller = new AbortController();
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch });
    const lookup = remote.lookup.bind(remote);
    vi.spyOn(remote, "lookup").mockImplementation(async (...args) => {
      const result = await lookup(...args);
      caller.abort(null);
      return result;
    });
    await expect(accessFusePath(remote, "/directory", mode, { signal: caller.signal })).rejects.toBe(null);
    expect(mock.requests.map(request => request.headers.get("Depth"))).toEqual(["0", "0"]);
  });

  it.each([0, 4])("admits long paths by default and honors optional limits for mode %s", async mode => {
    const mock = new MockDav();
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch });
    const deep = "/d".repeat(257);
    const long = "/" + "x".repeat(65_536);
    for (let depth = 1; depth <= 257; depth++) mock.files.set("/d".repeat(depth), null);
    mock.files.set(long, new Uint8Array([1]));
    for (const path of ["/".repeat(65_537), "/.".repeat(257), deep, long]) {
      await expect(accessFusePath(remote, path, mode)).resolves.toBeUndefined();
      await expect(statFusePath(remote, path)).resolves.toBeDefined();
      const requests = mock.requests.length;
      const options = { pathLimits: { maxPathBytes: 65_536, maxPathComponents: 256 } };
      await expect(statFusePath(remote, path, options)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
      for (const accessMode of [mode, 1, 5]) {
        await expect(accessFusePath(remote, path, accessMode, options)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
      }
      expect(mock.requests).toHaveLength(requests);
    }
  });

  it.each([0, 4])("preserves mode %s collection suffix requirements", async mode => {
    const mock = new MockDav();
    mock.files.set("/file", new Uint8Array([1]));
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch });
    for (const path of ["/file/", "/file/."]) {
      await expect(accessFusePath(remote, path, mode)).rejects.toMatchObject({ code: "ENOTDIR", syscall: "resolve", path });
    }
    expect(mock.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
  });

  it.each([0, 4])("retains the aggregate metadata-walk deadline for mode %s", async mode => {
    vi.useFakeTimers();
    const mock = new MockDav();
    mock.files.set("/directory", null);
    mock.files.set("/directory/child", null);
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async (url, init) => {
        await new Promise(resolve => setTimeout(resolve, 6));
        return mock.fetch(url, init);
      }
    });
    const pending = accessFusePath(remote, "/directory/child/missing", mode).catch(error => error);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ code: "ETIMEDOUT" });
    expect(mock.requests).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 4])("preserves caller cancellation during mode %s metadata lookup", async mode => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const reason = new Error("cancel access");
    const mock = new MockDav();
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async (url, init) => {
        await new Promise(resolve => setTimeout(resolve, 6));
        return mock.fetch(url, init);
      }
    });
    const pending = accessFusePath(remote, "/".repeat(65_537), mode, { signal: caller.signal }).catch(error => error);
    await vi.advanceTimersByTimeAsync(2);
    caller.abort(reason);
    await vi.runAllTimersAsync();
    expect(await pending).toBe(reason);
    expect(mock.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
