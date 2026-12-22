import { statFusePath, readFuseFile, resolveFusePath } from '@poe-code/safe-fs/core';
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

afterEach(() => vi.unstubAllGlobals());

function remote(response: Response, size: number, options = {}) {
  const mock = new MockDav();
  mock.files.set("/file", new Uint8Array(size));
  response.headers.set("ETag", mock.etag("/file")!);
  return createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/", ...options,
    fetch: async (url, init) => init?.method === "GET" ? response : mock.fetch(url, init),
  });
}

function streamed(chunks: Uint8Array[], headers = {}) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }), { headers });
}

describe("WebDAV response storage", () => {
  it("buffers writable opens in one allocation without copying each declared-length chunk", async () => {
    const chunks = [new Uint8Array(4096).fill(1), new Uint8Array(4096).fill(2)];
    const fs = remote(streamed(chunks, { "Content-Length": "8192" }), 8192);
    const entry = await resolveFusePath(fs, "/file");
    const allocations: unknown[] = [];
    vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) { allocations.push(args[0]); return Reflect.construct(target, args); },
    }));
    const handle = await fs.open(entry.ino, { access: "readwrite" });
    vi.unstubAllGlobals();
    const data = await fs.read(entry.ino, handle, 0n, 8192);
    await fs.release(entry.ino, handle);
    await entry.forget();
    expect(data).toEqual(new Uint8Array([...chunks[0]!, ...chunks[1]!]));
    expect(allocations.filter(value => value === chunks[0] || value === chunks[1])).toHaveLength(0);
    expect(allocations.filter(value => value === 8192)).toHaveLength(1);
  });

  it.each([{}, { "Content-Length": "1", "Content-Encoding": "gzip" }])("bounds growing storage and preserves bytes: %j", async headers => {
    const chunks = [new Uint8Array(3).fill(1), new Uint8Array(5).fill(2), new Uint8Array(9).fill(3)];
    const data = await readFuseFile(remote(streamed(chunks, headers), 17, { maxResponseBytes: 20 }), "/file");
    expect([...data]).toEqual(chunks.flatMap(chunk => [...chunk]));
    expect(data.buffer.byteLength).toBeLessThanOrEqual(20);
  });

  it("rejects oversized responses with an explicit ceiling before reading", async () => {
    const response = new Response(new ReadableStream({ start(controller) { controller.close(); } }), { headers: { "Content-Length": String(16 * 1024 * 1024 + 1) } });
    await expect(readFuseFile(remote(response, 1, { maxResponseBytes: 16 * 1024 * 1024 }), "/file")).rejects.toMatchObject({ code: "EFBIG" });
  });

  it("limits metadata before decoding with an explicit ceiling", async () => {
    const fs = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", maxXmlBytes: 1024 * 1024,
      fetch: async () => new Response("", { status: 207, headers: { "Content-Length": String(1024 * 1024 + 1) } }),
    });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "EFBIG" });
  });

  it("buffers unknown-length writable opens without retaining chunk copies or a final result copy", async () => {
    const chunks = [new Uint8Array(3), new Uint8Array(5), new Uint8Array(9)];
    const fs = remote(streamed(chunks), 17, { maxResponseBytes: 20 });
    const entry = await resolveFusePath(fs, "/file");
    const allocations: unknown[] = [];
    vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) { allocations.push(args[0]); return Reflect.construct(target, args); },
    }));
    const handle = await fs.open(entry.ino, { access: "readwrite" });
    vi.unstubAllGlobals();
    const data = await fs.read(entry.ino, handle, 0n, 8192);
    await fs.release(entry.ino, handle);
    await entry.forget();
    expect(data.byteLength).toBe(17);
    expect(allocations).toEqual([0, 3, 8, 17]);
  });

  it.each([2, 4, "invalid"])("preserves Content-Length validation: %s", async length => {
    await expect(readFuseFile(remote(streamed([new Uint8Array(3)], { "Content-Length": String(length) }), typeof length === "number" ? length : 3), "/file")).rejects.toMatchObject({ code: "EIO" });
  });

  it("cancels unknown-length responses exceeding the configured limit", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(5)); }, cancel,
    }));
    await expect(readFuseFile(remote(response, 5, { maxResponseBytes: 4 }), "/file")).rejects.toMatchObject({ code: "EFBIG" });
    expect(cancel).toHaveBeenCalled();
  });
});

it("accepts response bytes above the former default ceiling", async () => {
  const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
  const result = await readFuseFile(remote(streamed([bytes]), bytes.length), "/file");
  expect(result.byteLength).toBe(bytes.byteLength);
});
