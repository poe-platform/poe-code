import {afterEach, beforeEach, expect, it, vi} from "vitest";
import path from "node:path";
import {mkdirFusePath, writeFuseFile, symlinkFusePath, renameFusePath, createMemoryFuseFileSystem, type FuseFileSystem} from "@poe-platform/safe-fs/core";
import * as platform from "#safe-js-platform";
import {createRootedSourceResolver} from "./source-files.js";

// Default-host dispatch uses a native Memory core here; package smoke covers
// actual host descriptors without creating files in unit tests.
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal<typeof import("../platform/node.js")>(),
  openHostSourceFileSystem: vi.fn()
}));
let directory: string;
let grant: string;
let outside: string;
let core: FuseFileSystem;
let resolver: Awaited<ReturnType<typeof createRootedSourceResolver>> | undefined;
beforeEach(async () => {
  vi.clearAllMocks();
  const memory = createMemoryFuseFileSystem();
  core = memory;
  vi.mocked(platform.openHostSourceFileSystem).mockResolvedValue(core);
  vi.spyOn(core, "destroy");
  directory = "/source-host";
  grant = path.join(directory, "grant");
  outside = path.join(directory, "outside");
  await mkdirFusePath(core, grant, {recursive: true});
  await mkdirFusePath(core, outside);
  await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode("export const value=1"));
  await writeFuseFile(core, path.join(outside, "secret.js"), new TextEncoder().encode("export const secret=true"));
});
afterEach(async () => {
  try {await resolver?.dispose();}
  finally {
    await core?.destroy();
    resolver = undefined;
    vi.restoreAllMocks();
  }
});
const entry = () => path.join(grant, "entry.js");

it("loads only explicitly rooted relative host sources", async () => {
  resolver = await createRootedSourceResolver(grant);
  expect(await resolver("./dep.js", entry(), {}))
    .toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
  for (const specifier of ["../outside/secret.js", "node:fs", "https://example.com/x.js", "acorn", path.join(outside, "secret.js")])
    expect(await resolver(specifier, entry(), {})).toBeUndefined();
});

it("canonicalizes aliases and denies escaping host symlinks", async () => {
  await symlinkFusePath(core, "dep.js", path.join(grant, "alias.js"));
  await symlinkFusePath(core, path.join(outside, "secret.js"), path.join(grant, "escape.js"));
  resolver = await createRootedSourceResolver(grant);
  expect(await resolver("./alias.js", entry(), {})).toEqual(await resolver("./dep.js", entry(), {}));
  expect(await resolver("./escape.js", entry(), {})).toBeUndefined();
});

it("loads text with a distinct canonical identity and preserves decoded contents", async () => {
  const source="\uFEFFexport default 'literal';\n\0";
  await writeFuseFile(core,path.join(grant,"dep.js"),new TextEncoder().encode(source));
  await symlinkFusePath(core,"dep.js",path.join(grant,"alias.js"));
  resolver=await createRootedSourceResolver(grant);
  const text=await resolver("./dep.js",entry(),{attributes:[["type","text"]]});
  expect(text).toMatchObject({source,type:"text"});
  expect(text?.id).not.toBe((await resolver("./dep.js",entry(),{}))?.id);
  expect(await resolver("./alias.js",entry(),{attributes:[["type","text"]]})).toEqual(text);
});

it("does not search extensions, package files, or directory indexes", async () => {
  await mkdirFusePath(core, path.join(grant, "pkg"));
  await writeFuseFile(core, path.join(grant, "pkg/index.js"), new TextEncoder().encode("export default 2"));
  resolver = await createRootedSourceResolver(grant);
  expect(await resolver("./dep", entry(), {})).toBeUndefined();
  expect(await resolver("./pkg", entry(), {})).toBeUndefined();
});

it("accepts referrers through the granted root's canonical alias", async () => {
  const alias = path.join(directory, "alias");
  await symlinkFusePath(core, grant, alias);
  resolver = await createRootedSourceResolver(alias);
  expect(await resolver("./dep.js", path.join(alias, "entry.js"), {}))
    .toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
  expect(await resolver("../outside/secret.js", path.join(alias, "entry.js"), {})).toBeUndefined();
});

it("keeps a host root acquired before its pathname is replaced", async () => {
  const lookup = core!.lookup.bind(core!);
  let replaced = false;
  vi.spyOn(core!, "lookup").mockImplementation(async (...args) => {
    const result = await lookup(...args);
    if (!replaced && new TextDecoder().decode(args[1]) === "grant") {
      replaced = true;
      await renameFusePath(core, grant, path.join(directory, "held"));
      await symlinkFusePath(core, outside, grant);
    }
    return result;
  });
  resolver = await createRootedSourceResolver(grant);
  expect(await resolver("./dep.js", entry(), {}))
    .toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
  expect(core!.destroy).not.toHaveBeenCalled();
});

it("does not read a replacement ancestor outside the pinned host grant", async () => {
  resolver = await createRootedSourceResolver(grant);
  const open = core!.open.bind(core);
  vi.spyOn(core!, "open").mockImplementationOnce(async (...args) => {
    await renameFusePath(core, grant, path.join(directory, "held"));
    await symlinkFusePath(core, outside, grant);
    return open(...args);
  });
  expect(await resolver("./dep.js", entry(), {})).toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
});

it("reads the original host inode after its pathname is replaced during read", async () => {
  resolver = await createRootedSourceResolver(grant);
  const read = core!.read.bind(core);
  vi.spyOn(core!, "read").mockImplementationOnce(async (...args) => {
    await renameFusePath(core, path.join(grant, "dep.js"), path.join(grant, "prior.js"));
    await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode("export const value=2"));
    return read(...args);
  });
  expect(await resolver("./dep.js", entry(), {}))
    .toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
});

it("releases the host source handle when reading fails", async () => {
  resolver = await createRootedSourceResolver(grant);
  const failure = new Error("source read failed");
  const release = vi.spyOn(core!, "release");
  vi.spyOn(core!, "read").mockRejectedValueOnce(failure);
  await expect(resolver("./dep.js", entry(), {})).rejects.toBe(failure);
  expect(release).toHaveBeenCalledOnce();
});

it.each(["file", "directory"])("keeps the acquired host inode when a %s replaces its name before open", async replacement => {
  resolver = await createRootedSourceResolver(grant);
  const open = core!.open.bind(core);
  const release = vi.spyOn(core!, "release");
  vi.spyOn(core!, "open").mockImplementationOnce(async (...args) => {
    await renameFusePath(core, path.join(grant, "dep.js"), path.join(grant, "prior.js"));
    if (replacement === "file") await writeFuseFile(core, path.join(grant, "dep.js"), new TextEncoder().encode("export const value=2"));
    else await mkdirFusePath(core, path.join(grant, "dep.js"));
    return open(...args);
  });
  expect(await resolver("./dep.js", entry(), {}))
    .toEqual({id: path.join(grant, "dep.js"), source: "export const value=1"});
  const sourceInode = vi.mocked(core!.open).mock.calls[0]![0];
  expect(release.mock.calls.filter(([ino]) => ino === sourceInode)).toHaveLength(1);
});

it("closes the host source handle after cancellation during open", async () => {
  resolver = await createRootedSourceResolver(grant);
  const controller = new AbortController();
  const reason = new Error("cancel source read");
  const open = core!.open.bind(core);
  const release = vi.spyOn(core!, "release");
  const read = vi.spyOn(core!, "read");
  vi.spyOn(core!, "open").mockImplementationOnce(async (...args) => {
    const fh = await open(...args);
    controller.abort(reason);
    return fh;
  });
  await expect(resolver("./dep.js", entry(), {signal: controller.signal})).rejects.toBe(reason);
  await resolver.dispose();
  expect(read).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("destroys its owned native core exactly once after grant retirement", async () => {
  resolver = await createRootedSourceResolver(grant);
  const forgotten = vi.spyOn(core!, "forget");
  const destroy = vi.spyOn(core!, "destroy");
  const disposal = resolver.dispose();
  expect(resolver.dispose()).toBe(disposal);
  await disposal;
  expect(forgotten).toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(forgotten.mock.invocationCallOrder.at(-1)!).toBeLessThan(destroy.mock.invocationCallOrder[0]!);
});


it("destroys the owned host core even when grant cleanup fails, preserving the first error", async () => {
  resolver = await createRootedSourceResolver(grant);
  const failure = new Error("grant forget failed");
  const forget = core!.forget.bind(core);
  vi.spyOn(core!, "forget").mockImplementation(async (...args) => {
    await forget(...args);
    throw failure;
  });
  const destroy = core!.destroy.bind(core);
  vi.spyOn(core!, "destroy").mockImplementationOnce(async () => {
    await destroy();
    throw new Error("core destroy failed");
  });
  const disposed = resolver.dispose();
  await expect(disposed).rejects.toBe(failure);
  expect(resolver.dispose()).toBe(disposed);
  expect(core!.destroy).toHaveBeenCalled();
  // The expected rejected disposal is already observed; the fixture's final
  // native destroy is idempotent and closes nothing a second time.
  resolver = undefined;
});


it("retires an invalid canonical host grant before destroying its owned core", async () => {
  await symlinkFusePath(core, "/source-host/grant", "/root-link");
  const readlink = core!.readlink.bind(core);
  const lookup = core!.lookup.bind(core);
  vi.spyOn(core!, "readlink").mockImplementation(async (...args) => {
    await readlink(...args);
    return Uint8Array.of(255);
  });
  vi.spyOn(core!, "lookup").mockImplementation((parent, name, options) =>
    lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("source-host") : name, options));
  const forgotten = vi.spyOn(core!, "forget");
  await expect(createRootedSourceResolver("/root-link")).rejects.toBeInstanceOf(TypeError);
  expect(forgotten).toHaveBeenCalledTimes(2);
  expect(core!.destroy).toHaveBeenCalledOnce();
  expect(forgotten.mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(core!.destroy).mock.invocationCallOrder[0]!);
});
