import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

it.each(["all", "null", "provided-descriptors", "default-descriptors"] as const)("routes ordinary device-directory mutations through retained backing in %s", async selection => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dev");
  await writeFuseFile(backing, "/dev/ordinary", Uint8Array.of(1));
  await writeFuseFile(backing, "/dev/null", Uint8Array.of(2));
  const devices = selection === "default-descriptors" ? createDeviceFuseFileSystem(backing) : backing;
  const view = selection === "all" || selection === "null" ? createDeviceFuseFileSystem(backing, undefined, selection)
    : createDeviceFuseFileSystem(devices, new Map());
  try {
    await removeFusePath(view, "/dev/ordinary");
    await expect(statFusePath(backing, "/dev/ordinary")).rejects.toMatchObject({code:"ENOENT"});
    await writeFuseFile(view, "/dev/new", Uint8Array.of(3));
    expect(await readFuseFile(backing, "/dev/new")).toEqual(Uint8Array.of(3));
    const parent = await resolveFusePath(view, "/dev");
    try {
      expect(parent.attr).toMatchObject({treeRemoval:false,recursiveRemoval:false});
      expect(await view.getattr(parent.ino)).toMatchObject({treeRemoval:false,recursiveRemoval:false});
      for (const name of selection.endsWith("descriptors") ? ["fd", "stdin", "stdout", "stderr"] : selection === "all" ? ["null", "zero", "random", "urandom"] : ["null"]) {
        await expect(view.unlink!(parent.ino, new TextEncoder().encode(name))).rejects.toMatchObject({code:"EBUSY"});
      }
      if (selection === "provided-descriptors") {
        await removeFusePath(view, "/dev/null");
        await expect(statFusePath(backing, "/dev/null")).rejects.toMatchObject({code:"ENOENT"});
      } else {
        await expect(removeFusePath(view, "/dev/null")).rejects.toMatchObject({code:"EBUSY"});
        expect(await readFuseFile(backing, "/dev/null")).toEqual(Uint8Array.of(2));
      }
    } finally { await parent.forget(); }
  } finally {
    await view.destroy();
    if (devices !== backing) await devices.destroy();
    await backing.destroy();
  }
});

it.each(["all", "null", "descriptors"] as const)("%s device directory mutations keep the retained parent without shadowing its new path", async selection => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dev");
  await writeFuseFile(backing, "/dev/ordinary", Uint8Array.of(1));
  const reserved = selection === "descriptors" ? "stdout" : "null";
  await writeFuseFile(backing, `/dev/${reserved}`, Uint8Array.of(3));
  const view = selection === "descriptors" ? createDeviceFuseFileSystem(backing, new Map()) : createDeviceFuseFileSystem(backing, undefined, selection);
  const parent = await resolveFusePath(view, "/dev");
  try {
    await renameFusePath(backing, "/dev", "/moved");
    await mkdirFusePath(backing, "/dev");
    await writeFuseFile(backing, "/dev/ordinary", Uint8Array.of(2));
    await view.unlink!(parent.ino, new TextEncoder().encode("ordinary"));
    await expect(statFusePath(backing, "/moved/ordinary")).rejects.toMatchObject({code:"ENOENT"});
    expect(await readFuseFile(backing, "/dev/ordinary")).toEqual(Uint8Array.of(2));
    expect(await readFuseFile(view, `/moved/${reserved}`)).toEqual(Uint8Array.of(3));
    await expect(view.unlink!(parent.ino, new TextEncoder().encode(reserved))).rejects.toMatchObject({code:"EBUSY"});
  } finally { await parent.forget(); await view.destroy(); await backing.destroy(); }
});

it("creating a closed descriptor alias under backing dev reports the missing descriptor", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dev");
  const view = createDeviceFuseFileSystem(backing, new Map());
  try {
    await expect(writeFuseFile(view, "/dev/stdout", Uint8Array.of(1))).rejects.toMatchObject({code:"ENOENT"});
  } finally { await view.destroy(); await backing.destroy(); }
});

it.each(["all", "null", "descriptors"] as const)("%s device directory refuses opaque trash restores that could replace reserved names", async selection => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dev");
  const trashRestore = vi.fn(async () => {});
  const storage = {...backing, trashRestore};
  const view = selection === "descriptors" ? createDeviceFuseFileSystem(storage, new Map()) : createDeviceFuseFileSystem(storage, undefined, selection);
  const parent = await resolveFusePath(view, "/dev");
  try {
    await expect(view.trashRestore!(parent.ino, "opaque-item")).rejects.toMatchObject({code:"EBUSY"});
    expect(trashRestore).not.toHaveBeenCalled();
  } finally { await parent.forget(); await view.destroy(); await backing.destroy(); }
});

it.each(["all", "null", "descriptors"] as const)("%s mounted device boundaries retain the protected directory view", async selection => {
  const backing = createMemoryFuseFileSystem(), devices = createMemoryFuseFileSystem();
  await writeFuseFile(devices, "/ordinary", Uint8Array.of(1));
  await mkdirFusePath(devices, "/nested");
  await writeFuseFile(devices, "/nested/child", Uint8Array.of(2));
  const reserved = new TextEncoder().encode(selection === "descriptors" ? "stdout" : "null");
  const mount = createMountFuseFileSystem([{path:"/", core:backing, readOnly:false}, {path:"/dev", core:devices, readOnly:false}]);
  const view = selection === "descriptors" ? createDeviceFuseFileSystem(mount, new Map()) : createDeviceFuseFileSystem(mount, undefined, selection);
  try {
    const directory = await view.lookup(view.root, new TextEncoder().encode("dev"));
    expect(directory.boundary).toBe(directory.ino);
    const child = await view.lookup(directory.ino, new TextEncoder().encode("ordinary"));
    expect(child.boundary).toBe(directory.ino);
    const nested = await view.lookup(directory.ino, new TextEncoder().encode("nested"));
    const grandchild = await view.lookup(nested.ino, new TextEncoder().encode("child"));
    expect(nested.boundary).toBe(directory.ino);
    expect(grandchild.boundary).toBe(directory.ino);
    for (let index = 0; index < 10; index++) {
      const repeated = await view.lookup(view.root, new TextEncoder().encode("dev"));
      expect(repeated.ino).toBe(directory.ino);
      const retained = await view.lookup(repeated.ino, new TextEncoder().encode("nested"));
      expect(retained.boundary).toBe(directory.ino);
      await view.forget(repeated.ino, 1);
      await view.forget(retained.ino, 1);
    }
    await renameFusePath(view, "/dev/ordinary", "/dev/moved");
    expect(await readFuseFile(view, "/dev/moved")).toEqual(Uint8Array.of(1));
    const created = await view.mkdir!(directory.ino, new TextEncoder().encode("new"), undefined);
    expect(created.boundary).toBe(directory.ino);
    await view.forget(created.ino, 1);
    await view.forget(nested.ino, 1);
    await view.forget(directory.ino, 1);
    await expect(view.unlink!(child.boundary!, reserved)).rejects.toMatchObject({code:"EBUSY"});
    await view.forget(child.ino, 1);
    await expect(view.unlink!(grandchild.boundary!, reserved)).rejects.toMatchObject({code:"EBUSY"});
    await view.forget(grandchild.ino, 1);
    await expect(view.getattr(directory.ino)).rejects.toMatchObject({code:"EBADF"});
  } finally { await view.destroy(); await mount.destroy(); await devices.destroy(); await backing.destroy(); }
});
