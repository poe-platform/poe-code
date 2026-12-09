import { statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

afterEach(() => { vi.useRealTimers(); });

describe("WebDAV ancestor-walk deadlines", () => {
  it.each(["stat", "writeFile", "writeStream"] as const)(
    "bounds the complete %s walk before further requests or upload acquisition",
    async operation => {
      vi.useFakeTimers();
      const mock = new MockDav();
      let parent = "";
      for (let index = 0; index < 5; index++) {
        parent += "/directory";
        mock.files.set(parent, null);
      }
      const methods: string[] = [];
      const acquire = vi.fn(async function* () { yield new Uint8Array([1]); });
      const remote = createWebDavFuseFileSystem({
        baseUrl: "https://example.invalid/dav/",
        timeoutMs: 10,
        requestStreamSupport: true,
        fetch: async (url, init) => {
          methods.push(init.method!);
          await new Promise(resolve => setTimeout(resolve, 6));
          return mock.fetch(url, init);
        }
      });
      const path = parent + "/missing";
      const pending = (operation === "stat"
        ? statFusePath(remote, path)
        : operation === "writeFile"
          ? writeFuseFile(remote, path, new Uint8Array([1]), { flag: "wx" })
          : writeFuseFile(remote, path, { [Symbol.asyncIterator]: acquire }, { flag: "wx" })
      ).catch(error => error);
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ code: "ETIMEDOUT" });
      expect(methods).toEqual(["PROPFIND", "PROPFIND"]);
      expect(acquire).not.toHaveBeenCalled();
      expect(mock.files.has(path)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["stat", "writeFile", "writeStream"] as const)("bounds %s path depth and UTF-8 bytes when configured before fetching", async operation => {
    vi.useFakeTimers();
    const fetch = vi.fn();
    const acquire = vi.fn(async function* () { yield new Uint8Array([1]); });
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch, requestStreamSupport: true });
    const options = { pathLimits: { maxPathComponents: 256, maxPathBytes: 65_536 } };
    for (const path of ["/directory".repeat(257), "/" + "é".repeat(32_768)]) {
      const pending = operation === "stat" ? statFusePath(remote, path, options)
        : operation === "writeFile" ? writeFuseFile(remote, path, new Uint8Array([1]), options)
          : writeFuseFile(remote, path, { [Symbol.asyncIterator]: acquire }, options);
      await expect(pending).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("admits paths exactly at configured component and byte boundaries", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch });
    for (const path of ["/d".repeat(256), "/" + "x".repeat(65_535)]) {
      await expect(statFusePath(remote, path, { pathLimits: { maxPathComponents: 256, maxPathBytes: 65_536 } })).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("isolates concurrent walks even when the caller reuses an options object", async () => {
    vi.useFakeTimers();
    const mock = new MockDav();
    mock.files.set("/directory", null);
    mock.files.set("/file", new Uint8Array([1]));
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async (url, init) => {
        await new Promise(resolve => setTimeout(resolve, new URL(url).pathname === "/dav/" ? 0 : url.endsWith("/file") ? 8 : 6));
        return mock.fetch(url, init);
      }
    });
    const options = {};
    const first = statFusePath(remote, "/directory/missing", options).catch(error => error);
    await vi.advanceTimersByTimeAsync(5);
    let secondSettled = false;
    const second = statFusePath(remote, "/file", options).finally(() => { secondSettled = true; });
    await vi.advanceTimersByTimeAsync(5);
    expect(await first).toMatchObject({ code: "ETIMEDOUT" });
    expect(secondSettled).toBe(false);
    await vi.runAllTimersAsync();
    expect(await second).toMatchObject({ type: "file", size: 1n });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives the upload its own request deadline after successful preflight", async () => {
    vi.useFakeTimers();
    const mock = new MockDav();
    mock.files.set("/directory", null);
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async (url, init) => {
        await new Promise(resolve => setTimeout(resolve, init.method === "PROPFIND" ? 2 : 8));
        return mock.fetch(url, init);
      }
    });
    const pending = writeFuseFile(remote, "/directory/file", new Uint8Array([1]), { flag: "wx" });
    await vi.runAllTimersAsync();
    await pending;
    expect(mock.files.get("/directory/file")).toEqual(new Uint8Array([1]));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("disposes a walk failing during an ancestor request, caller cancellation %s", async cancelled => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const reason = new Error("caller cancellation");
    let requests = 0;
    const remote = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", timeoutMs: 10,
      fetch: async (url, init) => {
        const first = requests++ === 0;
        await new Promise(resolve => setTimeout(resolve, 4));
        return first ? new MockDav().fetch(url, init) : new Response(null, { status: 500 });
      }
    });
    const pending = statFusePath(remote, "/directory/missing", { signal: caller.signal }).catch(error => error);
    await vi.advanceTimersByTimeAsync(5);
    if (cancelled) caller.abort(reason);
    await vi.advanceTimersByTimeAsync(3);
    const error = await pending;
    if (cancelled) expect(error).toBe(reason);
    else expect(error).toMatchObject({ code: "EIO" });
    expect(requests).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
