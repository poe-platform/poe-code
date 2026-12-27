import { mkdirFusePath, writeFuseFile, symlinkFusePath, renameFusePath, removeFusePath } from "@poe-platform/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createQuotaFuseFileSystem, type FuseFileSystem } from "@poe-platform/safe-fs/core";
import { createRootedSourceResolver } from "./source-files.js";

async function createResolver(...args: Parameters<typeof createRootedSourceResolver>) {
  const resolver = await createRootedSourceResolver(...args);
  onTestFinished(() => resolver.dispose());
  return resolver;
}

it("loads source modules through an explicitly granted portable filesystem", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 42;"));
  await writeFuseFile(adapter, "/outside.ajs", new TextEncoder().encode("export const secret = 1;"));
  await symlinkFusePath(adapter, "/outside.ajs", "/source/escape.ajs");
  const resolver = await createResolver("/source", adapter);
  expect(await resolver.entryId("entry.ajs")).toBe("/source/entry.ajs");
  expect(await resolver("./value.ajs", "/source/entry.ajs", {})).toEqual({ id: "/source/value.ajs", source: "export const value = 42;" });
  expect(await resolver("./escape.ajs", "/source/entry.ajs", {})).toBeUndefined();
  expect(await resolver("../outside.ajs", "/source/entry.ajs", {})).toBeUndefined();
});

it("reads the retained source inode when its pathname is replaced before open", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const core = adapter;
  const open = core.open.bind(core);
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  vi.spyOn(core, "open").mockImplementationOnce(async (...args) => {
    await renameFusePath(adapter, "/source/value.ajs", "/source/prior.ajs");
    await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 2;"));
    release.mockClear(); forget.mockClear();
    return open(...args);
  });
  const resolver = await createResolver("/source", adapter);
  expect(await resolver("./value.ajs", "/source/entry.ajs", {}))
    .toEqual({ id: "/source/value.ajs", source: "export const value = 1;" });
  expect(release).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledTimes(1);
  await resolver.dispose();
  expect(forget).toHaveBeenCalledTimes(2);
});

it("loads portable source through FUSE without legacy retained-read methods", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 42;"));
  expect("openReadFile" in adapter).toBe(false);
  const resolver = await createResolver("/source", adapter);
  expect(await resolver("./value.ajs", "/source/entry.ajs", {})).toEqual({ id: "/source/value.ajs", source: "export const value = 42;" });
});

it.each(["open", "read"] as const)("releases source lookup references after FUSE %s failure", async operation => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const core = adapter;
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  const failure = new Error("source backend failed");
  vi.spyOn(core, operation).mockRejectedValueOnce(failure);
  const resolver = await createResolver("/source", adapter);
  await expect(resolver("./value.ajs", "/source/entry.ajs", {})).rejects.toBe(failure);
  expect(release).toHaveBeenCalledTimes(operation === "read" ? 1 : 0);
  expect(forget).toHaveBeenCalledTimes(1);
  await resolver.dispose();
  expect(forget).toHaveBeenCalledTimes(2);
});

it("releases the source handle and all lookups after cancellation during open", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const core = adapter;
  const controller = new AbortController();
  const reason = new Error("cancel source");
  const open = core.open.bind(core);
  const release = vi.spyOn(core, "release");
  const forget = vi.spyOn(core, "forget");
  const read = vi.spyOn(core, "read");
  vi.spyOn(core, "open").mockImplementationOnce(async (...args) => {
    const fh = await open(...args);
    controller.abort(reason);
    return fh;
  });
  const resolver = await createResolver("/source", adapter);
  await expect(resolver("./value.ajs", "/source/entry.ajs", {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(read).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledTimes(2);
});

it("keeps source lookup beneath the held grant through an ancestor swap and restore", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await mkdirFusePath(adapter, "/outside");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  await writeFuseFile(adapter, "/outside/value.ajs", new TextEncoder().encode("export const secret = 2;"));
  const resolver = await createResolver("/source", adapter);
  const lookup = adapter.lookup.bind(adapter);
  vi.spyOn(adapter, "lookup").mockImplementationOnce(async (...args) => {
    const result = await lookup(...args);
    await renameFusePath(adapter, "/source", "/held-source");
    await symlinkFusePath(adapter, "/outside", "/source");
    return result;
  });
  const open = adapter.open.bind(adapter);
  vi.spyOn(adapter, "open").mockImplementationOnce(async (...args) => {
    const fh = await open(...args);
    await removeFusePath(adapter, "/source");
    await renameFusePath(adapter, "/held-source", "/source");
    return fh;
  });
  expect(await resolver("./value.ajs", "/source/entry.ajs", {}))
    .toEqual({id: "/source/value.ajs", source: "export const value = 1;"});
});

it.each([false, true])("keeps the creation-time grant when its ancestor is replaced (restore during lookup: %s)", async restore => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/a/source", {recursive: true});
  await mkdirFusePath(adapter, "/b/source", {recursive: true});
  await writeFuseFile(adapter, "/a/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  await writeFuseFile(adapter, "/b/source/value.ajs", new TextEncoder().encode("export const secret = 2;"));
  const resolver = await createResolver("/a/source", adapter);
  await renameFusePath(adapter, "/a", "/held");
  await symlinkFusePath(adapter, "/b", "/a");
  const lookup = adapter.lookup.bind(adapter);
  vi.spyOn(adapter, "lookup").mockImplementationOnce(async (...args) => {
    if (restore) {
      await removeFusePath(adapter, "/a");
      await renameFusePath(adapter, "/held", "/a");
    }
    return lookup(...args);
  });
  const read = vi.spyOn(adapter, "read");
  expect(await resolver("./value.ajs", "/a/source/entry.ajs", {}))
    .toEqual({id: "/a/source/value.ajs", source: "export const value = 1;"});
  expect(read).toHaveBeenCalled();
});

it.each(["release", "entry", "all"])("preserves the source read error when %s cleanup fails", async failureAt => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const resolver = await createResolver("/source", adapter);
  const core = adapter;
  const readFailure = new Error("primary source read failed");
  const cleanupFailure = new Error("cleanup failed");
  vi.spyOn(core, "read").mockRejectedValueOnce(readFailure);
  const release = core.release.bind(core);
  const releaseSpy = vi.spyOn(core, "release").mockImplementation(async (...args) => {
    await release(...args);
    if (failureAt === "release" || failureAt === "all") throw cleanupFailure;
  });
  const forget = core.forget.bind(core);
  const lookup = core.lookup.bind(core);
  let fileInode: object | symbol | undefined;
  vi.spyOn(core, "lookup").mockImplementation(async (...args) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    if (name === "value.ajs") fileInode = entry.ino;
    return entry;
  });
  const forgetSpy = vi.spyOn(core, "forget").mockImplementation(async (...args) => {
    await forget(...args);
    if ((failureAt === "all" || failureAt === "entry") && args[0] === fileInode)
      throw cleanupFailure;
  });
  await expect(resolver("./value.ajs", "/source/entry.ajs", {})).rejects.toBe(readFailure);
  expect(releaseSpy).toHaveBeenCalledOnce();
  expect(forgetSpy).toHaveBeenCalledWith(fileInode, 1);

});


it("disposes the grant once, rejects new calls, and drains a cancelled import", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const resolver = await createResolver("/source", adapter);
  const core = adapter;
  const forget = vi.spyOn(core, "forget");
  const release = vi.spyOn(core, "release");
  const controller = new AbortController();
  const failure = new Error("cancel pending source");
  let entered!: () => void;
  const reading = new Promise<void>(resolve => {entered = resolve;});
  vi.spyOn(core, "read").mockImplementationOnce(async () => {
    entered();
    return new Promise((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {once: true});
    });
  });
  const pending = resolver("./value.ajs", "/source/entry.ajs", {signal: controller.signal});
  const rejected = expect(pending).rejects.toBe(failure);
  await reading;
  const disposing = resolver.dispose();
  expect(resolver.dispose()).toBe(disposing);
  let disposed = false;
  void disposing.then(() => {disposed = true;});
  await expect(resolver("./value.ajs", "/source/entry.ajs", {})).rejects.toThrow("disposed");
  await expect(resolver.entryId("entry.ajs")).rejects.toThrow("disposed");
  expect(disposed).toBe(false);
  expect(forget).not.toHaveBeenCalled();
  controller.abort(failure);
  await rejected;
  await disposing;
  expect(release).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledTimes(2);
  await resolver.dispose();
  expect(forget).toHaveBeenCalledTimes(2);
});

it("releases a retained root rejected during resolver construction", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/file", new Uint8Array());
  const forget = vi.spyOn(adapter, "forget");
  await expect(createRootedSourceResolver("/file", adapter)).rejects.toThrow("must be a directory");
  expect(forget).toHaveBeenCalledOnce();
});

it("reports grant disposal failure once without reopening admission", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  const resolver = await createRootedSourceResolver("/source", adapter);
  const forget = adapter.forget.bind(adapter);
  const failure = new Error("grant cleanup failed");
  const spy = vi.spyOn(adapter, "forget").mockImplementation(async (...args) => {
    await forget(...args);
    throw failure;
  });
  const disposing = resolver.dispose();
  await expect(disposing).rejects.toBe(failure);
  expect(resolver.dispose()).toBe(disposing);
  await expect(resolver("./value.ajs", "/source/entry.ajs", {})).rejects.toThrow("disposed");
  expect(spy).toHaveBeenCalledOnce();
});


it("keeps an admitted import alive when its adapter disposes the resolver reentrantly", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  const resolver = await createResolver("/source", adapter);
  const lookup = adapter.lookup.bind(adapter);
  let disposal: Promise<void> | undefined;
  vi.spyOn(adapter, "lookup").mockImplementationOnce((...args) => {
    disposal = resolver.dispose();
    return lookup(...args);
  });
  const forget = vi.spyOn(adapter, "forget");
  expect(await resolver("./value.ajs", "/source/entry.ajs", {}))
    .toEqual({id: "/source/value.ajs", source: "export const value = 1;"});
  await disposal;
  expect(forget).toHaveBeenCalledTimes(2);
  await expect(resolver("./value.ajs", "/source/entry.ajs", {})).rejects.toThrow("disposed");
});

it("keeps the grant through repeated ancestor replacements between imports", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/source");
  await mkdirFusePath(adapter, "/outside");
  await writeFuseFile(adapter, "/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  await writeFuseFile(adapter, "/outside/value.ajs", new TextEncoder().encode("export const secret = 2;"));
  const resolver = await createResolver("/source", adapter);
  const lookup = vi.spyOn(adapter, "lookup");
  for (let i = 0; i < 3; i++) {
    await renameFusePath(adapter, "/source", "/held");
    await symlinkFusePath(adapter, "/outside", "/source");
    lookup.mockClear();
    expect(await resolver("./value.ajs", "/source/entry.ajs", {}))
      .toEqual({id: "/source/value.ajs", source: "export const value = 1;"});
    expect(lookup.mock.calls.every(([, name]) => new TextDecoder().decode(name) === "value.ajs")).toBe(true);
    await removeFusePath(adapter, "/source");
    await renameFusePath(adapter, "/held", "/source");
  }
});


it("keeps the root acquired during a native walk when its ancestor is replaced", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/a/source", {recursive: true});
  await mkdirFusePath(adapter, "/b/source", {recursive: true});
  await writeFuseFile(adapter, "/a/source/value.ajs", new TextEncoder().encode("export const value = 1;"));
  await writeFuseFile(adapter, "/b/source/value.ajs", new TextEncoder().encode("export const secret = 2;"));
  const lookup = adapter.lookup.bind(adapter);
  vi.spyOn(adapter, "lookup").mockImplementation(async (...args) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "source") {
      await renameFusePath(adapter, "/a", "/held");
      await symlinkFusePath(adapter, "/b", "/a");
    }
    return entry;
  });
  const resolver = await createResolver("/a/source", adapter);
  for (let i = 0; i < 3; i++) expect(await resolver("./value.ajs", "/a/source/entry.ajs", {}))
    .toEqual({id: "/a/source/value.ajs", source: "export const value = 1;"});
});


it("refuses a non-native adapter before trying legacy pathname authority", async () => {
  const realpath = vi.fn(), open = vi.fn();
  const unsupported = { realpath, openReadFile: open };
  await expect(createRootedSourceResolver("/source", unsupported as unknown as FuseFileSystem)).rejects.toThrow();
  expect(realpath).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});


it.each(["readonly", "quota"])("imports sources through a native %s wrapper", async policy => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/source");
  const source = new TextEncoder().encode("export const value = 42;");
  await writeFuseFile(memory, "/source/value.ajs", source);
  const adapter = policy === "readonly" ? createReadOnlyFuseFileSystem(memory)
    : createQuotaFuseFileSystem((memory), {maxBytes: source.length});
  const resolver = await createRootedSourceResolver("/source", adapter);
  try {
    expect(await resolver("./value.ajs", "/source/entry.ajs", {}))
      .toEqual({id: "/source/value.ajs", source: "export const value = 42;"});
  } finally {await resolver.dispose(); await adapter.destroy(); await memory.destroy();}
});

it("identifies JSON files independently of the requested import type", async () => {
  const adapter=createMemoryFuseFileSystem();
  await mkdirFusePath(adapter,"/source");
  await writeFuseFile(adapter,"/source/value.json",new TextEncoder().encode('{"value":42}'));
  const resolver=await createResolver("/source",adapter);
  expect(await resolver("./value.json","/source/entry.js",{}))
    .toEqual({id:"/source/value.json",source:'{"value":42}',type:"json"});
});
