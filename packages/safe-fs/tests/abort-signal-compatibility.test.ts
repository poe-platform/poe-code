import { writeFuseFile, readFuseFileStream, readFuseFile, renameFusePath, statFusePath } from '@poe-code/safe-fs/core';
import { getEventListeners } from "node:events";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  FsError,
  createMemoryFuseFileSystem,
  MockS3Client,
  createS3FuseFileSystem,
  createWebDavFuseFileSystem,
  collectBytes,
  createNodeFsBridge,
  createS3Transport,
  toByteSource
} from "../src/index.js";
import type { WebDavFetch, WebDavFuseOptions } from "../src/index.js";
import { MockDav } from "./migration/fs/webdav/mock.js";

const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, "any");
const originalTimeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
const bytes = new Uint8Array([0, 128, 255]);
const fileProperties =
  '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/file</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>3</d:getcontentlength><d:getetag>"version"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';

function properties(url: string): string {
  return new URL(url).pathname === "/dav/"
    ? '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
    : fileProperties;
}

function expectReleased(...signals: AbortSignal[]): void {
  for (const signal of signals) expect(getEventListeners(signal, "abort")).toEqual([]);
}

afterAll(() => {
  expect(Object.getOwnPropertyDescriptor(AbortSignal, "any")).toEqual(originalAny);
  expect(Object.getOwnPropertyDescriptor(AbortSignal, "timeout")).toEqual(originalTimeout);
});

describe.each(["native environment", "AbortSignal.any unavailable"])("%s", (profile) => {
  let observedSignals: AbortSignal[];

  function createObservedWebDav(options: WebDavFuseOptions): ReturnType<typeof createWebDavFuseFileSystem> {
    const binding = options.atomicEmptyDirectory;
    return createWebDavFuseFileSystem({
      ...options,
      fetch(url, init) {
        expect(init.signal).toBeInstanceOf(AbortSignal);
        observedSignals.push(init.signal!);
        return options.fetch.call(this, url, init);
      },
      ...(binding === undefined
        ? {}
        : {
            atomicEmptyDirectory: {
              ...binding,
              removeEmptyDirectory(request) {
                expect(request.signal).toBeInstanceOf(AbortSignal);
                observedSignals.push(request.signal!);
                return binding.removeEmptyDirectory.call(this, request);
              }
            }
          })
    });
  }

  function expectWebDavReleased(count: number, caller: AbortSignal): void {
    expect(observedSignals).toHaveLength(count);
    expectReleased(caller, ...observedSignals);
  }

  beforeEach(() => {
    observedSignals = [];
    if (profile === "AbortSignal.any unavailable") {
      expect(Reflect.deleteProperty(AbortSignal, "any")).toBe(true);
      expect(Reflect.get(AbortSignal, "any")).toBeUndefined();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalAny === undefined) Reflect.deleteProperty(AbortSignal, "any");
    else Object.defineProperty(AbortSignal, "any", originalAny);
    expect(Object.getOwnPropertyDescriptor(AbortSignal, "any")).toEqual(originalAny);
    expect(Object.getOwnPropertyDescriptor(AbortSignal, "timeout")).toEqual(originalTimeout);
  });

  it("keeps the single-signal bridge path working", async () => {
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/file", bytes);
    const caller = new AbortController();
    const bridge = createNodeFsBridge((filesystem), { signal: caller.signal });
    expect(await bridge.readFile("/file", "hex")).toBe("0080ff");
    expectReleased(caller.signal);
  });

  it("combines bridge and per-call signals through successful reads and writes", async () => {
    const configured = new AbortController();
    const caller = new AbortController();
    const bridge = createNodeFsBridge((createMemoryFuseFileSystem()), { signal: configured.signal });
    for (let iteration = 0; iteration < 3; iteration += 1) {
      await bridge.writeFile("/file", bytes, { signal: caller.signal });
      expect(await bridge.readFile("/file", { encoding: "hex", signal: caller.signal })).toBe(
        "0080ff"
      );
      expectReleased(configured.signal, caller.signal);
    }
  });

  it.each(["configured", "per-call"])(
    "preserves the first %s abort reason at the bridge's backing call",
    async (first) => {
      const configured = new AbortController();
      const caller = new AbortController();
      const reason = Object.freeze({ source: first });
      const laterReason = Object.freeze({ source: "later" });
      const filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/file", bytes);
      const core = filesystem;
      onTestFinished(() => core.destroy());
      const release = vi.spyOn(core, "release");
      let retired!: () => void;
      const done = new Promise<void>(resolve => {retired = resolve;});
      const forgetEntry = core.forget.bind(core);
      const forget = vi.spyOn(core, "forget").mockImplementation(async (...args) => {await forgetEntry(...args); retired();});
      let forwarded: AbortSignal | undefined;
      const read = vi.spyOn(core, "read").mockImplementation(async (_ino, _fh, _offset, _size, options) => {
        forwarded = options?.signal;
        const [winner, later] =
          first === "configured" ? [configured, caller] : [caller, configured];
        winner.abort(reason);
        later.abort(laterReason);
        forwarded?.throwIfAborted();
        return bytes;
      });
      const bridge = createNodeFsBridge((filesystem), { signal: configured.signal });
      await expect(bridge.readFile("/file", { signal: caller.signal })).rejects.toMatchObject({
        code: "ABORT_ERR"
      });
      expect(read).toHaveBeenCalledOnce();
      expect(forwarded?.reason).toBe(reason);
      await done;
      expect(release).toHaveBeenCalledOnce();
      expect(forget).toHaveBeenCalledOnce();
      expectReleased(configured.signal, caller.signal);
    }
  );

  it("rejects pre-aborted bridge inputs without invoking the backing filesystem", async () => {
    const configured = new AbortController();
    const caller = new AbortController();
    configured.abort(Object.freeze({ source: "configured" }));
    caller.abort(Object.freeze({ source: "caller" }));
    const filesystem = createMemoryFuseFileSystem();
    const read = vi.spyOn(filesystem, "lookup");
    onTestFinished(() => filesystem.destroy());
    const bridge = createNodeFsBridge((filesystem), { signal: configured.signal });
    await expect(bridge.readFile("/file", { signal: caller.signal })).rejects.toMatchObject({
      code: "ABORT_ERR"
    });
    expect(read).not.toHaveBeenCalled();
    expectReleased(configured.signal, caller.signal);
  });

  it("preserves backend rejection and releases both bridge inputs", async () => {
    const configured = new AbortController();
    const caller = new AbortController();
    const failure = new Error("backing read failed");
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/file", bytes);
    const core = filesystem;
    onTestFinished(() => core.destroy());
    const release = vi.spyOn(core, "release");
    const forget = vi.spyOn(core, "forget");
    vi.spyOn(core, "read").mockRejectedValue(failure);
    const bridge = createNodeFsBridge((filesystem), { signal: configured.signal });
    await expect(bridge.readFile("/file", { signal: caller.signal })).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
    expect(forget).toHaveBeenCalledOnce();
    expectReleased(configured.signal, caller.signal);
  });

  it("streams S3 reads with an explicit caller signal", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/file", bytes);
    const caller = new AbortController();
    const result = await collectBytes(readFuseFileStream(filesystem, "/file", { signal: caller.signal }), {
      maxBytes: bytes.length
    });
    expect(result).toEqual(bytes);
    expectReleased(caller.signal);
  });

  it("streams S3 writes with an explicit caller signal", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    const caller = new AbortController();
    await filesystem.publish!(filesystem.root, new TextEncoder().encode("file"), toByteSource(bytes), { expected: null, signal: caller.signal });
    expect(await readFuseFile(filesystem, "/file", { maxBytes: bytes.length })).toEqual(bytes);
    expectReleased(caller.signal);
  });

  it("uses the S3 conditional-PUT rename fallback with a caller signal", async () => {
    const client = new MockS3Client({ buckets: ["test"] });
    const transport = createS3Transport(client, { ...client.capabilities, conditionalCopy: false });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/source", bytes);
    const caller = new AbortController();
    await renameFusePath(filesystem, "/source", "/destination", { signal: caller.signal });
    expect(await readFuseFile(filesystem, "/destination", { maxBytes: bytes.length })).toEqual(bytes);
    await expect(statFusePath(filesystem, "/source")).rejects.toMatchObject({ code: "ENOENT" });
    expectReleased(caller.signal);
  });

  it("aborts the S3 read transport on iterator return without aborting the caller", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const get = transport.getObjectStream.bind(transport);
    let forwarded: AbortSignal | undefined;
    vi.spyOn(transport, "getObjectStream").mockImplementation(async (input, options) => {
      forwarded = options?.abortSignal;
      return get(input, options);
    });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/file", bytes);
    const caller = new AbortController();
    const iterator = readFuseFileStream(filesystem, "/file", { signal: caller.signal })[
      Symbol.asyncIterator
    ]();
    expect((await iterator.next()).value).toEqual(bytes);
    await iterator.return?.(undefined);
    expect(forwarded?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expectReleased(caller.signal);
  });

  it("preserves caller reason at the S3 transport during cancellation", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const get = transport.getObjectStream.bind(transport);
    const caller = new AbortController();
    const reason = Object.freeze({ source: "caller" });
    let forwarded: AbortSignal | undefined;
    vi.spyOn(transport, "getObjectStream").mockImplementation(async (input, options) => {
      const output = await get(input, options);
      forwarded = options?.abortSignal;
      caller.abort(reason);
      return output;
    });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    await writeFuseFile(filesystem, "/file", bytes);
    await expect(
      collectBytes(readFuseFileStream(filesystem, "/file", { signal: caller.signal }), {
        maxBytes: bytes.length
      })
    ).rejects.toBe(reason);
    expect(forwarded?.reason).toBe(reason);
    expectReleased(caller.signal);
  });

  it("releases the S3 caller after an upload producer rejects", async () => {
    const transport = new MockS3Client({ buckets: ["test"] });
    const filesystem = createS3FuseFileSystem({ transport, bucket: "test" });
    const caller = new AbortController();
    const failure = new Error("upload producer failed");
    const source = (async function* () {
      yield bytes;
      throw failure;
    })();
    await expect(
      filesystem.publish!(filesystem.root, new TextEncoder().encode("file"), source, { expected: null, signal: caller.signal })
    ).rejects.toBe(failure);
    expectReleased(caller.signal);
  });

  it("performs WebDAV requests with a caller signal and releases deadline inputs", async () => {
    const fetch = vi.fn<WebDavFetch>(async (url) => new Response(properties(url), { status: 207 }));
    const filesystem = createObservedWebDav({ baseUrl: "https://example.invalid/dav/", fetch });
    const caller = new AbortController();
    expect((await filesystem.lookup(filesystem.root, new TextEncoder().encode("file"), { signal: caller.signal } )).attr).toMatchObject({
      type: "file",
      size: BigInt(bytes.length)
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expectWebDavReleased(2, caller.signal);
  });

  it("releases WebDAV request signals after an injected transport rejects", async () => {
    const failure = new Error("transport failed");
    const fetch = vi.fn<WebDavFetch>().mockRejectedValue(failure);
    const filesystem = createObservedWebDav({ baseUrl: "https://example.invalid/dav/", fetch });
    const caller = new AbortController();
    await expect(filesystem.lookup(filesystem.root, new TextEncoder().encode("file"), { signal: caller.signal })).rejects.toMatchObject({
      code: "EIO",
      cause: failure
    });
    expectWebDavReleased(1, caller.signal);
  });

  it("releases WebDAV request signals when a read iterator returns early", async () => {
    const fetch: WebDavFetch = async (url, init) =>
      init.method === "PROPFIND" ? new Response(properties(url), { status: 207 }) : new Response(bytes, { headers: { ETag: '"version"' } });
    const filesystem = createObservedWebDav({ baseUrl: "https://example.invalid/dav/", fetch });
    const caller = new AbortController();
    const entry = await filesystem.lookup(filesystem.root, new TextEncoder().encode("file"), { signal: caller.signal });
    const fh = await filesystem.open(entry.ino, { signal: caller.signal });
    expect(await filesystem.read(entry.ino, fh, 0n, 1, { signal: caller.signal })).toEqual(bytes.slice(0, 1));
    await filesystem.release(entry.ino, fh);
    await filesystem.forget(entry.ino, 1);
    expect(caller.signal.aborted).toBe(false);
    expectWebDavReleased(3, caller.signal);
  });

  it("preserves stream-construction failure and releases WebDAV input signals", async () => {
    const failure = new Error("stream construction failed");
    const fetch = vi.fn<WebDavFetch>(async () => {
      throw new Error("Unexpected transport call");
    });
    const filesystem = createObservedWebDav({
      baseUrl: "https://example.invalid/dav/",
      fetch,
      requestStreamSupport: true
    });
    const caller = new AbortController();
    vi.spyOn(globalThis, "ReadableStream").mockImplementation(function () {
      throw failure;
    });
    await expect(
      filesystem.publish!(filesystem.root, new TextEncoder().encode("file"), toByteSource(bytes), { expected: null, signal: caller.signal })
    ).rejects.toBe(failure);
    expect(fetch).not.toHaveBeenCalled();
    expectWebDavReleased(0, caller.signal);
  });

  it("preserves an atomic-rmdir binding error and releases its input signals", async () => {
    const failure = new FsError("EIO", { syscall: "rmdir", path: "/empty" });
    const mock = new MockDav();
    mock.files.set("/empty", null);
    const removeEmptyDirectory = vi.fn(async () => {
      throw failure;
    });
    const filesystem = createObservedWebDav({
      baseUrl: "https://example.invalid/dav/",
      fetch: mock.fetch,
      atomicEmptyDirectory: {
        namespaceUrl: "https://example.invalid/dav/",
        removeEmptyDirectory
      }
    });
    const caller = new AbortController();
    await expect(filesystem.rmdir!(filesystem.root, new TextEncoder().encode("empty"), { signal: caller.signal })).rejects.toBe(failure);
    expect(removeEmptyDirectory).toHaveBeenCalledOnce();
    expect(mock.requests).toMatchObject([
      { url: "https://example.invalid/dav/empty", init: { method: "PROPFIND" } }
    ]);
    expectWebDavReleased(2, caller.signal);
  });

  it.each([false, true])("uploads WebDAV streams with caller signal=%s", async (withCaller) => {
    const uploaded: number[] = [];
    const fetch = vi.fn<WebDavFetch>(async (_url, init) => {
      expect(init.method).toBe("PUT");
      expect(Reflect.get(init, "duplex")).toBe("half");
      if (!(init.body instanceof ReadableStream)) throw new Error("Expected a streaming upload");
      const reader = init.body.getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          uploaded.push(...chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      return new Response(null, { status: 201 });
    });
    const filesystem = createObservedWebDav({
      baseUrl: "https://example.invalid/dav/",
      fetch,
      requestStreamSupport: true
    });
    const caller = new AbortController();
    await filesystem.publish!(filesystem.root, new TextEncoder().encode("file"), toByteSource(bytes), {
      expected: null,
      ...(withCaller ? { signal: caller.signal } : {})
    });
    expect(uploaded).toEqual(Array.from(bytes));
    expect(fetch).toHaveBeenCalledOnce();
    expectWebDavReleased(1, caller.signal);
  });

  it.each(["caller", "timeout"])(
    "preserves WebDAV %s cancellation reason and error mapping",
    async (winner) => {
      const caller = new AbortController();
      let reason: unknown = Object.freeze({ source: winner });
      let forwarded: AbortSignal | null | undefined;
      const fetch: WebDavFetch = async (url, init) => {
        forwarded = init.signal;
        const signal = init.signal;
        if (signal == null) throw new Error("Missing forwarded signal");
        if (winner === "caller") {
          caller.abort(reason);
          return new Response(properties(url), { status: 207 });
        }
        return new Promise<Response>((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              reason = signal.reason;
              resolve(new Response(properties(url), { status: 207 }));
            },
            { once: true }
          );
        });
      };
      const filesystem = createObservedWebDav({
        baseUrl: "https://example.invalid/dav/",
        fetch,
        timeoutMs: 20
      });
      const wait = setTimeout(() => {}, 1000);
      try {
        const failure: unknown = await filesystem.lookup(filesystem.root, new TextEncoder().encode("file"), { signal: caller.signal })
          .catch((error: unknown) => error);
        if (winner === "caller") expect(failure).toBe(reason);
        else {
          expect(failure).toMatchObject({ code: "ETIMEDOUT", cause: reason });
          expect(failure).toBeInstanceOf(FsError);
          expect((failure as FsError).cause).toBe(reason);
        }
        expect(forwarded?.reason).toBe(reason);
        if (winner === "timeout") {
          expect(reason).toBeInstanceOf(DOMException);
          expect(reason).toMatchObject({
            name: "TimeoutError",
            message: "The operation was aborted due to timeout"
          });
        }
        expectWebDavReleased(1, caller.signal);
      } finally {
        clearTimeout(wait);
      }
    }
  );

  it("passes a composed signal to the WebDAV atomic empty-directory binding", async () => {
    const mock = new MockDav();
    mock.files.set("/empty", null);
    const removeEmptyDirectory = vi.fn(
      async (request: {
        operation: "atomic-empty-rmdir/v1";
        namespaceUrl: string;
        path: string;
        signal?: AbortSignal;
      }) => ({
        operation: request.operation,
        namespaceUrl: request.namespaceUrl,
        path: request.path,
        outcome: "removed" as const
      })
    );
    const filesystem = createObservedWebDav({
      baseUrl: "https://example.invalid/dav/",
      fetch: mock.fetch,
      atomicEmptyDirectory: { namespaceUrl: "https://example.invalid/dav/", removeEmptyDirectory }
    });
    const caller = new AbortController();
    await filesystem.rmdir!(filesystem.root, new TextEncoder().encode("empty"), { signal: caller.signal });
    expect(removeEmptyDirectory).toHaveBeenCalledOnce();
    expect(removeEmptyDirectory.mock.calls[0]?.[0]).toMatchObject({
      operation: "atomic-empty-rmdir/v1",
      namespaceUrl: "https://example.invalid/dav/",
      path: "/empty",
      signal: expect.any(AbortSignal)
    });
    expect(mock.requests).toMatchObject([
      { url: "https://example.invalid/dav/empty", init: { method: "PROPFIND" } }
    ]);
    expectWebDavReleased(2, caller.signal);
  });
});
