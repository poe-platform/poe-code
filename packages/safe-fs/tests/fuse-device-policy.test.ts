import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const operation of ["write", "append"] as const) for (const length of [0, 1]) {
  it(`lets timer cancellation interrupt native device ${operation} of ${length} bytes`, async () => {
    const memory = createMemoryFuseFileSystem(), view = createDeviceFuseFileSystem(memory);
    const directory = await view.lookup(view.root, bytes("dev"));
    const device = await view.lookup(directory.ino, bytes("null"));
    const fh = await view.open(device.ino, { access: "write", special: "character" });
    const controller = new AbortController(), reason = new Error("cancel repeated null writes");
    const timer = setTimeout(() => controller.abort(reason), 0);
    try {
      await expect((async () => {
        for (let index = 0; index < 256; index++) {
          if (operation === "write") await view.write!(device.ino, fh, 0n, new Uint8Array(length), { signal: controller.signal });
          else await view.append!(device.ino, fh, new Uint8Array(length), { signal: controller.signal });
        }
        throw new Error("null writes starved timer cancellation");
      })()).rejects.toBe(reason);
    } finally {
      clearTimeout(timer);
      await view.release(device.ino, fh);
      await view.forget(device.ino, 1); await view.forget(directory.ino, 1);
      await view.destroy(); await memory.destroy();
    }
  });
}

it("protects virtual device ancestors before backing mutation", async () => {
  const memory = createMemoryFuseFileSystem(), view = createDeviceFuseFileSystem(memory);
  const mutate = vi.spyOn(memory, "setattr"), link = vi.spyOn(memory, "link"), rmdir = vi.spyOn(memory, "rmdir");
  const directory = await view.lookup(view.root, bytes("dev"));
  try {
    for (const changes of [{ mode: 0 }, { atimeNs: 1n, mtimeNs: 2n }, { size: 1n }]) {
      await expect(view.setattr!(view.root, changes)).rejects.toMatchObject({ code: "EBUSY" });
    }
    await expect(view.link!(view.root, view.root, bytes("alias"))).rejects.toMatchObject({ code: "EPERM" });
    for (const name of ["null", "zero", "random", "urandom"]) {
      await expect(view.rmdir!(directory.ino, bytes(name))).rejects.toMatchObject({ code: "ENOTDIR" });
    }
    await expect(view.rmdir!(view.root, bytes("dev"))).rejects.toMatchObject({ code: "EBUSY" });
    expect(mutate).not.toHaveBeenCalled(); expect(link).not.toHaveBeenCalled(); expect(rmdir).not.toHaveBeenCalled();
    expect((await memory.getattr(memory.root)).mode! & 0o777).toBe(0o755);
  } finally { await view.forget(directory.ino, 1); await view.destroy(); await memory.destroy(); }
});
