import { expect, it } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { PythonStatTranslator } from "../src/python/stat.js";

for (const historical of [false, true]) {
  it(`provides stable complete device metadata over ${historical ? "historical" : "absent"} backing entries`, async () => {
    const backing = createMemoryFuseFileSystem();
    if (historical) {
      await mkdirFusePath(backing, "/dev");
      await writeFuseFile(backing, "/dev/null", Uint8Array.of(42));
    }
    await symlinkFusePath(backing, "/dev", "/devices");
    await symlinkFusePath(backing, "/dev/null", "/alias");
    const view = createDeviceFuseFileSystem(backing);
    const translator = new PythonStatTranslator();
    const root = await statFusePath(backing, "/");
    const device = await statFusePath(view, "/dev/null");
    const directory = await statFusePath(view, "/dev");
    expect(device).toMatchObject({
      type: "character", mode: 0o020666, size: 0n, allocatedBytes: 0n,
      uid: 0, gid: 0, dev: 0n, ino: 3n, nlink: 1n, preferredIoBlockSize: 4096n,
      atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n,
    });
    expect(directory).toMatchObject(historical ? { ...await statFusePath(backing, "/dev"), treeRemoval: false, recursiveRemoval: false } : {
      type: "directory", mode: 0o040755, size: 0n, allocatedBytes: 0n,
      uid: 0, gid: 0, dev: 0n, ino: 1n, nlink: 2n,
      atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n,
    });
    if (historical) expect(directory.identityDomain).toBe(root.identityDomain);
    else expect(device.identityDomain).toBe(directory.identityDomain);
    expect(device.identityDomain).not.toBe(root.identityDomain);
    const nativeDevice = await resolveFusePath(view, "/dev/null");
    const nativeRoot = await resolveFusePath(backing, "/");
    try {
      expect(translator.translate(nativeDevice).ino).not.toBe(translator.translate(nativeRoot).ino);
    } finally { await nativeDevice.forget(); await nativeRoot.forget(); }
    const otherBacking = createMemoryFuseFileSystem();
    const other = createDeviceFuseFileSystem(otherBacking);
    try { expect((await statFusePath(other, "/dev/null")).identityDomain).not.toBe(device.identityDomain); }
    finally { await other.destroy(); await otherBacking.destroy(); }
    for (const path of ["/dev/null", "dev/./null", "/devices/null"]) {
      expect(await statFusePath(view, path)).toEqual(device);
      expect(await statFusePath(view, path, { followFinal: false })).toEqual(device);
    }
    expect(await statFusePath(view, "/alias")).toEqual(device);
    expect(await statFusePath(view, "/alias", { followFinal: false })).toEqual(await statFusePath(backing, "/alias", { followFinal: false }));
    for (const path of ["/dev", "dev/.", "/devices/."]) {
      expect(await statFusePath(view, path)).toEqual(directory);
      expect(await statFusePath(view, path, { followFinal: false })).toEqual(directory);
    }
    (device as { uid?: number }).uid = 42;
    (directory as { gid?: number }).gid = 42;
    expect(await statFusePath(view, "/dev/null")).toMatchObject({ uid: 0, gid: 0 });
    expect(await statFusePath(view, "/dev", { followFinal: false })).toMatchObject({ uid: 0, gid: 0 });
    expect((await statFusePath(view, "/")).identityDomain).toBe(root.identityDomain);
    await view.destroy(); await backing.destroy();
  });
}

for (const access of ["read", "write", "readwrite"] as const) {
  it(`retains path metadata and virtual identity for ${access} null descriptors`, async () => {
    const backing = createMemoryFuseFileSystem();
    const view = createDeviceFuseFileSystem(backing);
    const expected = await statFusePath(view, "/dev/null");
    const nativeDescriptor = await openFuseFile(view, "/dev/null", { flag: "r", access });
    try {
      expect(await view.getattr(nativeDescriptor.ino, nativeDescriptor.fh)).toMatchObject({ uid: 0, gid: 0 });
      expect(await view.getattr(nativeDescriptor.ino, nativeDescriptor.fh)).toEqual(expected);
      if (access !== "read") expect(await view.write!(nativeDescriptor.ino, nativeDescriptor.fh, 0n, Uint8Array.of(42))).toBe(1);
      if (access !== "write") expect(await view.read(nativeDescriptor.ino, nativeDescriptor.fh, 0n, 1)).toEqual(new Uint8Array());
      await mkdirFusePath(backing, "/dev");
      await writeFuseFile(backing, "/dev/null", Uint8Array.of(1, 2, 3));
      const observed = await view.getattr(nativeDescriptor.ino, nativeDescriptor.fh);
      expect(observed).toEqual(expected);
      (observed as { gid?: number }).gid = 42;
      expect(await view.getattr(nativeDescriptor.ino, nativeDescriptor.fh)).toEqual(expected);
      expect(await statFusePath(view, "/dev/null", { followFinal: false })).toEqual(expected);
      const translator = new PythonStatTranslator();
      const nativeExpected = translator.translate(nativeDescriptor);
      expect(translator.translate({ ino: nativeDescriptor.ino, attr: await view.getattr(nativeDescriptor.ino, nativeDescriptor.fh) })).toEqual(nativeExpected);
      const nativeBacking = await resolveFusePath(backing, "/dev/null");
      try { expect(translator.translate(nativeBacking).ino).not.toBe(nativeExpected.ino); }
      finally { await nativeBacking.forget(); }
    } finally {
      await nativeDescriptor.release();
      await view.destroy(); await backing.destroy();
    }
  });
}
