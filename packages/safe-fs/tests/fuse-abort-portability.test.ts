import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { toByteSource } from "../src/contracts/io.js";
import { readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

const original = Object.getOwnPropertyDescriptor(AbortSignal, "any");
beforeEach(() => { Reflect.deleteProperty(AbortSignal, "any"); });
afterEach(() => { if (original) Object.defineProperty(AbortSignal, "any", original); });

it.each(["unstarted", "complete", "return", "failure"] as const)("stream %s retires caller listeners without AbortSignal.any", async ending => {
  const fs = createMemoryFuseFileSystem(), caller = new AbortController();
  try {
    await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
    const stream = readFuseFileStream(fs, ending === "failure" ? "/absent" : "/file", { signal: caller.signal, chunkSize: 1 });
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
    if (ending === "complete") {
      const bytes = [];
      for await (const chunk of stream) bytes.push(...chunk);
      expect(bytes).toEqual([1, 2]);
    } else if (ending === "failure") {
      await expect(stream.next()).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      if (ending === "return") expect((await stream.next()).value).toEqual(Uint8Array.of(1));
      await stream.return(undefined);
    }
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("releases combined scope listeners after success and admission failure", async () => {
  const memory = createMemoryFuseFileSystem();
  const owner = new AbortController(), caller = new AbortController();
  let fail = false;
  const fs = scopeFuseFileSystem(memory, () => { if (fail) throw false; }, owner.signal);
  try {
    await fs.getattr(fs.root, undefined, { signal: caller.signal });
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
    expect(getEventListeners(owner.signal, "abort")).toEqual([]);
    fail = true;
    await expect(fs.getattr(fs.root, undefined, { signal: caller.signal })).rejects.toBe(false);
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
    expect(getEventListeners(owner.signal, "abort")).toEqual([]);
  } finally { await fs.destroy(); await memory.destroy(); }
});

for (const wrapper of ["memory", "scope", "devices", "mount"] as const) {
  it(`${wrapper} publishes and retires caller listeners without AbortSignal.any`, async () => {
    const memory = createMemoryFuseFileSystem();
    const owner = new AbortController(), caller = new AbortController();
    const fs = wrapper === "scope" ? scopeFuseFileSystem(memory, () => {}, owner.signal)
      : wrapper === "devices" ? createDeviceFuseFileSystem(memory)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]) : memory;
    try {
      const name = new TextEncoder().encode("file");
      const entry = await fs.publish!(fs.root, name, toByteSource("data"), { expected: null, signal: caller.signal });
      expect(entry.attr.size).toBe(4n);
      await fs.forget(entry.ino, 1);
      expect(getEventListeners(caller.signal, "abort")).toEqual([]);
      await expect(fs.publish!(fs.root, name, toByteSource("bad"), { expected: null, mode: -1, signal: caller.signal })).rejects.toMatchObject({ code: "EINVAL" });
      expect(getEventListeners(caller.signal, "abort")).toEqual([]);
      expect(getEventListeners(owner.signal, "abort")).toEqual([]);
    } finally { await fs.destroy(); await memory.destroy(); }
  });
}
