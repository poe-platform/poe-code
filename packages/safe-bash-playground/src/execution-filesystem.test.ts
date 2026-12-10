import { onTestFinished, describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, FsError, createFilesystemHost, createFilesystemClient, encodeWorkerFailure, decodeWorkerFailure } from "./engine/index.js";

vi.mock("./engine/index.js", async () => {
  const { buildBrowserEngine } = await import("./engine/build-plugin.mjs");
  const built = await buildBrowserEngine();
  return import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`const navigator = { language: "en-US" };\n${built.code}\n//# sourceURL=safe-bash-browser-execution-filesystem.mjs`).toString("base64")}`
  );
});

const bytes = (text: string) => new TextEncoder().encode(text);
function fixture(memory = createMemoryFuseFileSystem()) {
  onTestFinished(() => memory.destroy());
  const controller = new AbortController();
  const host = createFilesystemHost(memory, controller.signal, { handles: 64, readBytes: 64 * 1024 });
  const sources = new Map<number, AsyncIterable<Uint8Array>>();
  let nextSource = 0;
  const remote = createFilesystemClient(structuredClone(host.data), async (method, args, signal, receive) => {
    signal?.throwIfAborted();
    try {
      const value = structuredClone(await host.invoke(method, structuredClone(args), signal, id => sources.get(id)!));
      receive?.(value);
      if (!["write", "append", "publish", "publishSymlink"].includes(method)) signal?.throwIfAborted();
      return value;
    } catch (error) { throw decodeWorkerFailure(structuredClone(encodeWorkerFailure(error))); }
  }, source => {
    const id = ++nextSource; sources.set(id, source);
    return { id, async close() { sources.delete(id); } };
  });
  return { memory, controller, host, remote };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}

describe("native execution filesystem bridge", () => {
  it("keeps opaque native handles, revisions and bigint metadata through replacement", async () => {
    const { memory, host, remote } = fixture();
    await writeFuseFile(memory, "/file", Uint8Array.of(0, 128, 255));
    try {
      const file = await remote.lookup(remote.root, bytes("file"));
      const alias = await remote.lookup(remote.root, bytes("file"));
      expect(file.ino).toBe(alias.ino);
      expect(file.attr.revision).toBe(alias.attr.revision);
      const handle = await remote.open(file.ino, { access: "readwrite" });
      await remote.rename!(remote.root, bytes("file"), remote.root, bytes("moved"));
      await remote.unlink!(remote.root, bytes("moved"));
      await writeFuseFile(memory, "/file", Uint8Array.of(9));
      await remote.setattr!(file.ino, { size: 5n }, handle);
      expect(await remote.read(file.ino, handle, 0n, 8)).toEqual(Uint8Array.of(0, 128, 255, 0, 0));
      expect((await remote.getattr(file.ino, handle)).size).toBe(5n);
      expect(await readFuseFile(memory, "/file")).toEqual(Uint8Array.of(9));
      await remote.release(file.ino, handle);
      await remote.forget(file.ino, 2);
    } finally { await host.close(); }
  });

  it("preserves guarded publication and rejects stale or forged authority", async () => {
    const { memory, host, remote } = fixture();
    await writeFuseFile(memory, "/file", bytes("old"));
    try {
      const file = await remote.lookup(remote.root, bytes("file"));
      const source = { async *[Symbol.asyncIterator]() { yield bytes("new"); } };
      const replacement = await remote.publish!(remote.root, bytes("file"), source, { expected: file.attr.revision! });
      await expect(remote.publish!(remote.root, bytes("file"), source, { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
      await expect(remote.getattr({ fuseToken: 1 } as never)).rejects.toMatchObject({ code: "EBADF" });
      await expect(remote.getattr(createMemoryFuseFileSystem().root)).rejects.toMatchObject({ code: "EBADF" });
      expect(await readFuseFile(memory, "/file")).toEqual(bytes("new"));
      await remote.forget(file.ino, 1); await remote.forget(replacement.ino, 1);
    } finally { await host.close(); }
  });

  it("bounds handles including pending release and bounds each native read", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new Uint8Array(128 * 1024));
    const read = vi.spyOn(memory, "read");
    const { host, remote } = fixture(memory);
    const gate = deferred<void>();
    const release = memory.release.bind(memory);
    vi.spyOn(memory, "release").mockImplementationOnce(async (...args) => { await gate.promise; await release(...args); });
    try {
      const file = await remote.lookup(remote.root, bytes("file"));
      const handles = await Promise.all(Array.from({ length: 64 }, () => remote.open(file.ino, { access: "read" })));
      await expect(remote.open(file.ino, { access: "read" })).rejects.toMatchObject({ code: "EMFILE" });
      expect((await remote.read(file.ino, handles[1]!, 0n, 1024 * 1024)).length).toBe(64 * 1024);
      expect(read).toHaveBeenCalledWith(expect.anything(), expect.anything(), 0n, 64 * 1024, expect.anything());
      const closing = remote.release(file.ino, handles[0]!);
      await expect(remote.open(file.ino, { access: "read" })).rejects.toMatchObject({ code: "EMFILE" });
      gate.resolve(); await closing;
      const recovered = await remote.open(file.ino, { access: "read" });
      await remote.release(file.ino, recovered);
      await Promise.all(handles.slice(1).map(handle => remote.release(file.ino, handle)));
      await remote.forget(file.ino, 1);
    } finally { gate.resolve(); await host.close(); }
  });

  it("drains pending native operations before releasing on cancellation", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("retained"));
    const gate = deferred<void>(), entered = deferred<void>();
    const read = memory.read.bind(memory);
    vi.spyOn(memory, "read").mockImplementation(async (...args) => { entered.resolve(); await gate.promise; return read(...args); });
    const release = vi.spyOn(memory, "release");
    const { controller, host, remote } = fixture(memory);
    const file = await remote.lookup(remote.root, bytes("file"));
    const handle = await remote.open(file.ino, { access: "read" });
    const reading = remote.read(file.ino, handle, 0n, 8).catch(error => error);
    await entered.promise;
    controller.abort();
    await Promise.resolve();
    expect(release).not.toHaveBeenCalled();
    gate.resolve(); await reading; await host.close();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await readFuseFile(memory, "/file")).toEqual(bytes("retained"));
  });

  it.each([false, 0, "", null, undefined, NaN])("retains falsey cleanup failure %s in the host drain", async reason => {
    const memory = createMemoryFuseFileSystem();
    const original = memory.release.bind(memory);
    vi.spyOn(memory, "release").mockImplementation(async (...args) => { await original(...args); throw reason; });
    const { host, remote } = fixture(memory);
    await remote.createAnonymous!(remote.root, 0o600);
    let caught = false;
    try { await host.close(); } catch (error) { caught = true; expect(error).toBe(reason); }
    expect(caught).toBe(true);
  });

  it("does not advertise missing optional native operations", async () => {
    const memory = createMemoryFuseFileSystem();
    delete memory.append;
    const { host, remote } = fixture(memory);
    expect(remote.append).toBeUndefined();
    await expect(host.invoke("not-a-method", [])).rejects.toMatchObject({ code: "ENOTSUP" });
    await host.close();
  });

  it("preserves error context and falsey thrown values", () => {
    const error = new FsError("EACCES", { syscall: "open", path: "/file", dest: "/other" });
    expect(decodeWorkerFailure(structuredClone(encodeWorkerFailure(error)))).toMatchObject({ code: "EACCES", syscall: "open", path: "/file", dest: "/other" });
    for (const value of [false, 0, "", null, undefined, NaN]) expect(decodeWorkerFailure(structuredClone(encodeWorkerFailure(value)))).toBe(value);
  });
});
