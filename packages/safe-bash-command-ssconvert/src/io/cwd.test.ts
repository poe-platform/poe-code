import { expect, it, vi } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs/core";
import { resolveVfsCwd, createEngine, createResourceIO, type Codec } from "../index.js";

const signal = new AbortController().signal;

it.each([undefined, "", "relative", "/bad\0name", "/actual"])("does not probe unusable or identical PWD %s", async pwd => {
  const fs = createMemoryFileSystem().fuse!, lookup = vi.spyOn(fs,"lookup");
  expect(await resolveVfsCwd("/actual", pwd, fs, signal)).toBe("/actual");
  expect(lookup).not.toHaveBeenCalled();
});

it("accepts a real directory alias using retained native inode tokens", async () => {
  const memory = createMemoryFileSystem();
  await memory.mkdir("/actual"); await memory.symlink("/actual","/alias");
  const fs = memory.fuse!, forget = vi.spyOn(fs,'forget');
  expect(await resolveVfsCwd("/actual", "/alias", fs, signal)).toBe("/alias");
  expect(forget).toHaveBeenCalled();
});

it.each([false,true])("ignores absent or matching display metadata when directory tokens differ (%s)", async missing => {
  const memory = createMemoryFileSystem();
  await memory.mkdir("/actual"); await memory.mkdir("/alias");
  const fs=memory.fuse!,lookup=fs.lookup.bind(fs),identityDomain={};
  vi.spyOn(fs,'lookup').mockImplementation(async(...args)=>{
    const entry=await lookup(...args);
    const {identityDomain:ignoredDomain,dev:ignoredDev,ino:ignoredIno,...attr}=entry.attr;
    return {...entry,attr:missing?attr:{...attr,identityDomain,dev:0n,ino:0n}};
  });
  expect(await resolveVfsCwd("/actual", "/alias", fs, signal)).toBe("/actual");
});

it("rejects a regular-file PWD even when it exists", async () => {
  const memory = createMemoryFileSystem();
  await memory.mkdir("/actual"); await memory.writeFile("/alias",new Uint8Array());
  expect(await resolveVfsCwd("/actual", "/alias", memory.fuse!, signal)).toBe("/actual");
});

it.each(["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "ENOTSUP"])("retains actual cwd when native lookup fails: %s", async code => {
  const fs=createMemoryFileSystem().fuse!;
  vi.spyOn(fs,'lookup').mockRejectedValue(Object.assign(new Error(code),{code}));
  expect(await resolveVfsCwd("/actual", "/alias", fs, signal)).toBe("/actual");
});

it.each(["before", "first", "second", "failure"])("preserves cancellation %s directory acquisition", async when => {
  const memory=createMemoryFileSystem();await memory.mkdir('/actual');await memory.symlink('/actual','/alias');
  const fs=memory.fuse!,lookup=fs.lookup.bind(fs),controller = new AbortController(), reason = { stop: when };
  const acquire = vi.spyOn(fs,'lookup').mockImplementation(async (...args) => {
    if (when === "first" || when === "second" && new TextDecoder().decode(args[1]) === "alias" || when === "failure") controller.abort(reason);
    if (when === "failure") throw new Error("host detail");
    return lookup(...args);
  });
  if (when === "before") controller.abort(reason);
  await expect(resolveVfsCwd("/actual", "/alias", fs, controller.signal)).rejects.toBe(reason);
  expect(acquire).toHaveBeenCalledTimes(when === "before" ? 0 : when === "second" ? 2 : 1);
});

it("binds SDK reads, writes and diagnostics to the verified alias without altering GETENV", async () => {
  const volume = createMemoryFileSystem();
  await volume.mkdir("/actual"); await volume.writeFile("/actual/input.fixture", new TextEncoder().encode("original"));
  await volume.symlink("/actual", "/alias");
  const pwd = "/alias", observed: string[] = [], paths: string[] = [];
  const cwd = await resolveVfsCwd("/actual", pwd, volume.fuse!, signal);
  const codec: Codec = { id: "fixture", description: "Logical cwd fixture", extensions: ["fixture"], probeContent: () => true,
    async read(_bytes, context) {
      observed.push(context.environment.env.PWD!);
      return { sheets: [{ id: "s", name: "Sheet", cells: [] }] };
    }, async write() { return new TextEncoder().encode("converted"); } };
  const engine = createEngine({ codecs: [codec], environment: { env: { PWD: pwd }, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100, outputBytes: 1000, cells: 10, sheets: 2, operations: 10 },
    filesystem: createResourceIO({ cwd, filesystem: {
      async read(path) { paths.push(path); return [await volume.readFile(path)]; },
      async write(path, bytes) { paths.push(path); await volume.writeFile(path, bytes); }
    } }) });
  try {
    await engine.convert({ input: { kind: "resource", uri: "input.fixture" }, destination: { kind: "resource", uri: "output.fixture" } }, { signal });
    expect(paths).toEqual(["/alias/input.fixture", "/alias/output.fixture"]);
    expect(observed).toEqual([pwd]);
    expect(new TextDecoder().decode(await volume.readFile("/actual/output.fixture"))).toBe("converted");
    await expect(engine.convert({ input: { kind: "resource", uri: "missing.fixture" }, destination: { kind: "resource", uri: "output.fixture" } }, { signal }))
      .rejects.toThrow("/alias/missing.fixture");
  } finally { await engine.dispose(); }
});
