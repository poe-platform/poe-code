import { mkdirFusePath, writeFuseFile, renameFusePath, symlinkFusePath, removeFusePath } from "@poe-platform/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createRootedSourceResolver } from "./source-files.js";
const encode = (text: string) => new TextEncoder().encode(text);
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/grant/sub", { recursive: true });
  await writeFuseFile(fs, "/grant/dep.js", encode("export const value=1"));
  onTestFinished(() => fs.destroy());
  return fs;
}
it("derives grant and source IDs from native walks without legacy realpath", async () => {
  const fs = await fixture();
  expect("realpath" in fs).toBe(false);
  const lookup = vi.spyOn(fs, "lookup"),
    resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  expect(lookup).toHaveBeenCalledOnce();
  expect(await resolver.entryId()).toBe("/grant/<entry>");
  expect(await resolver("./dep.js", "/grant/entry.js", {})).toEqual({
    id: "/grant/dep.js",
    source: "export const value=1"
  });
});
it("keeps reading the retained grant after its entire pathname is replaced", async () => {
  const fs = await fixture(),
    resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  await renameFusePath(fs, "/grant", "/held");
  await mkdirFusePath(fs, "/grant");
  await writeFuseFile(fs, "/grant/dep.js", encode("export const secret=2"));
  for (let i = 0; i < 3; i++)
    expect(await resolver("./dep.js", "/grant/entry.js", {})).toEqual({
      id: "/grant/dep.js",
      source: "export const value=1"
    });
  expect(await resolver.entryId("dep.js")).toBe("/grant/dep.js");
});
it("walks symlinks before dotdot and returns that observed canonical ID", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/grant/deep/child", { recursive: true });
  await writeFuseFile(fs, "/grant/deep/dep.js", encode("export const deep=true"));
  await symlinkFusePath(fs, "deep/child", "/grant/alias");
  const resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver("./alias/../dep.js", "/grant/entry.js", {})).toEqual({
    id: "/grant/deep/dep.js",
    source: "export const deep=true"
  });
  expect(await resolver.entryId("alias/../dep.js")).toBe("/grant/deep/dep.js");
});
it("rejects invalid canonical UTF8 bytes before a source open can alias replacement text", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "dep.js", "/grant/link");
  const core = fs,
    readlink = core.readlink.bind(core),
    lookup = core.lookup.bind(core);
  vi.spyOn(core, "readlink").mockImplementation(async (...args) => {
    await readlink(...args);
    return Uint8Array.of(255);
  });
  vi.spyOn(core, "lookup").mockImplementation((parent, name, options) =>
    lookup(parent, name.length === 1 && name[0] === 255 ? encode("dep.js") : name, options)
  );
  const resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  const open = vi.spyOn(core, "open");
  await expect(resolver("./link", "/grant/entry.js", {})).rejects.toBeInstanceOf(TypeError);
  expect(open).not.toHaveBeenCalled();
});

it("uses the creation walk for roots whose symlink precedes dotdot", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "/grant/sub", "/alias");
  const resolver = await createRootedSourceResolver("/alias/..", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver.entryId()).toBe("/grant/<entry>");
  expect(await resolver("./dep.js", "/grant/entry.js", {})).toEqual({
    id: "/grant/dep.js",
    source: "export const value=1"
  });
  const id = await resolver.entryId("dep.js");
  expect(await resolver.entryId(id)).toBe(id);
  const loaded = await resolver("./dep.js", id, {});
  expect(loaded).toEqual({ id, source: "export const value=1" });
  expect(await resolver("./dep.js", loaded!.id, {})).toEqual(loaded);
});
it("confines absolute symlink targets to the retained grant", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/dep.js", encode("outside"));
  await symlinkFusePath(fs, "/dep.js", "/grant/absolute.js");
  const resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver("./absolute.js", "/grant/entry.js", {})).toEqual({
    id: "/grant/dep.js",
    source: "export const value=1"
  });
  expect(await resolver.entryId("absolute.js")).toBe("/grant/dep.js");
});
it("preserves absent inline entry IDs and rejects explicit root escape", async () => {
  const fs = await fixture(),
    resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver.entryId()).toBe("/grant/<entry>");
  expect(await resolver.entryId("missing.js")).toBe("/grant/missing.js");
  expect(await resolver.entryId("sub/missing.js")).toBe("/grant/sub/missing.js");
  for (const name of [
    "../outside.js",
    "sub/../../outside.js",
    "/outside.js",
    "/grant/../outside.js"
  ])
    await expect(resolver.entryId(name)).rejects.toThrow("inside its granted root");
  for (const specifier of ["../outside.js", "./sub/../../outside.js"])
    expect(await resolver(specifier, "/grant/entry.js", {})).toBeUndefined();
});
it("requires each intermediate directory even when a following dotdot removes its label", async () => {
  const fs = await fixture(),
    resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver("./missing/../dep.js", "/grant/entry.js", {})).toBeUndefined();
  expect(await resolver("./dep.js/../dep.js", "/grant/entry.js", {})).toBeUndefined();
});
it("preserves distinct Unicode and BOM filenames in module IDs", async () => {
  const fs = await fixture(),
    names = ["é.js", "e\u0301.js", "\ufeffentry.js"];
  for (const name of names) await writeFuseFile(fs, `/grant/${name}`, encode(name));
  const resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  for (const name of names) {
    expect(await resolver(`./${name}`, "/grant/entry.js", {})).toEqual({
      id: `/grant/${name}`,
      source: name
    });
    expect(await resolver.entryId(name)).toBe(`/grant/${name}`);
  }
});
it("retires invalid canonical entry IDs without destroying a borrowed core", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "dep.js", "/grant/link");
  const core = fs,
    readlink = core.readlink.bind(core),
    lookup = core.lookup.bind(core);
  vi.spyOn(core, "readlink").mockImplementation(async (...args) => {
    await readlink(...args);
    return Uint8Array.of(255);
  });
  vi.spyOn(core, "lookup").mockImplementation((parent, name, options) =>
    lookup(parent, name.length === 1 && name[0] === 255 ? encode("dep.js") : name, options)
  );
  const resolver = await createRootedSourceResolver("/grant", fs),
    forget = vi.spyOn(core, "forget"),
    destroy = vi.spyOn(core, "destroy");
  onTestFinished(() => resolver.dispose());
  await expect(resolver.entryId("link")).rejects.toBeInstanceOf(TypeError);
  expect(forget).toHaveBeenCalledTimes(2);
  await resolver.dispose();
  expect(forget).toHaveBeenCalledTimes(3);
  expect(destroy).not.toHaveBeenCalled();
});
it("retires an invalid canonical grant without destroying a borrowed core", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "grant", "/root-link");
  const core = fs,
    readlink = core.readlink.bind(core),
    lookup = core.lookup.bind(core);
  vi.spyOn(core, "readlink").mockImplementation(async (...args) => {
    await readlink(...args);
    return Uint8Array.of(255);
  });
  vi.spyOn(core, "lookup").mockImplementation((parent, name, options) =>
    lookup(parent, name.length === 1 && name[0] === 255 ? encode("grant") : name, options)
  );
  const forget = vi.spyOn(core, "forget"),
    destroy = vi.spyOn(core, "destroy");
  await expect(createRootedSourceResolver("/root-link", fs)).rejects.toBeInstanceOf(TypeError);
  expect(forget).toHaveBeenCalledTimes(2);
  expect(destroy).not.toHaveBeenCalled();
});
it("cancels entry ID lookup promptly while disposal drains its eventual acquired reference", async () => {
  const fs = await fixture(),
    resolver = await createRootedSourceResolver("/grant", fs);
  onTestFinished(() => resolver.dispose());
  const core = fs,
    lookup = core.lookup.bind(core),
    forget = vi.spyOn(core, "forget"),
    controller = new AbortController(),
    reason = new Error("entry cancelled");
  let resume!: () => void, started!: () => void;
  const pending = new Promise<void>((resolve) => {
      resume = resolve;
    }),
    entered = new Promise<void>((resolve) => {
      started = resolve;
    });
  vi.spyOn(core, "lookup").mockImplementationOnce(async (...args) => {
    const entry = await lookup(...args);
    started();
    await pending;
    return entry;
  });
  const result = resolver.entryId("dep.js", { signal: controller.signal });
  await entered;
  controller.abort(reason);
  await expect(result).rejects.toBe(reason);
  let disposed = false;
  const disposal = resolver.dispose().then(() => {
    disposed = true;
  });
  await Promise.resolve();
  expect(disposed).toBe(false);
  expect(forget).not.toHaveBeenCalled();
  resume();
  await disposal;
  expect(forget).toHaveBeenCalledTimes(2);
  await expect(resolver.entryId()).rejects.toThrow("disposed");
});

it("preserves generated canonical IDs when their text also matches a granted alias", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, ".", "/grant/root-alias");
  const resolver = await createRootedSourceResolver("/grant/root-alias", fs);
  onTestFinished(() => resolver.dispose());
  expect(await resolver.entryId("/grant/root-alias/dep.js")).toBe("/grant/dep.js");
  await removeFusePath(fs, "/grant/root-alias");
  await mkdirFusePath(fs, "/grant/root-alias");
  await writeFuseFile(fs, "/grant/root-alias/dep.js", encode("descendant"));
  await writeFuseFile(fs, "/grant/root-alias/next.js", encode("descendant sibling"));
  const id = await resolver.entryId("root-alias/dep.js");
  expect(id).toBe("/grant/root-alias/dep.js");
  expect(await resolver.entryId(id)).toBe(id);
  expect(await resolver("./next.js", id, {})).toEqual({
    id: "/grant/root-alias/next.js",
    source: "descendant sibling"
  });
  const loaded = await resolver("./root-alias/dep.js", "/grant/entry.js", {});
  expect(loaded).toEqual({ id, source: "descendant" });
  expect(await resolver("./next.js", loaded!.id, {})).toEqual({
    id: "/grant/root-alias/next.js",
    source: "descendant sibling"
  });
});
