import { expect, it } from "vitest";
import { createDeviceFileSystem } from "../src/fs/devices/index.js";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { PythonStatTranslator } from "../src/python/stat.js";

for (const historical of [false, true]) {
  it(`provides stable complete device metadata over ${historical ? "historical" : "absent"} backing entries`, async () => {
    const backing = new MemoryFileSystem();
    if (historical) {
      await backing.mkdir("/dev");
      await backing.writeFile("/dev/null", Uint8Array.of(42));
    }
    await backing.symlink("/dev", "/devices");
    await backing.symlink("/dev/null", "/alias");
    const view = createDeviceFileSystem(backing);
    const translator = new PythonStatTranslator();
    const root = await backing.stat("/");
    const device = await view.stat("/dev/null");
    const directory = await view.stat("/dev");
    expect(device).toMatchObject({
      type: "character", mode: 0o020666, size: 0, allocatedBytes: 0,
      uid: 0, gid: 0, dev: 0, ino: 1, nlink: 1, preferredIoBlockSize: 4096,
      atimeMs: 0, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0,
    });
    expect(directory).toMatchObject({
      type: "directory", mode: 0o040755, size: 0, allocatedBytes: 0,
      uid: 0, gid: 0, dev: 0, ino: 2, nlink: 1,
      atimeMs: 0, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0,
    });
    expect(device.identityScope).toBe(directory.identityScope);
    expect(device.identityScope).not.toBe(root.identityScope);
    const nativeDevice = await resolveFusePath(view.fuse!, "/dev/null");
    const nativeRoot = await resolveFusePath(backing.fuse!, "/");
    try {
      expect(translator.translate(nativeDevice).ino).not.toBe(translator.translate(nativeRoot).ino);
    } finally { await nativeDevice.forget(); await nativeRoot.forget(); }
    expect((await createDeviceFileSystem(new MemoryFileSystem()).stat("/dev/null")).identityScope).not.toBe(device.identityScope);
    for (const path of ["/dev/null", "dev/./null", "/devices/null"]) {
      expect(await view.stat(path)).toEqual(device);
      expect(await view.lstat(path)).toEqual(device);
    }
    expect(await view.stat("/alias")).toEqual(device);
    expect(await view.lstat("/alias")).toEqual(await backing.lstat("/alias"));
    for (const path of ["/dev", "dev/.", "/devices/."]) {
      expect(await view.stat(path)).toEqual(directory);
      expect(await view.lstat(path)).toEqual(directory);
    }
    (device as { uid?: number }).uid = 42;
    (directory as { gid?: number }).gid = 42;
    expect(await view.stat("/dev/null")).toMatchObject({ uid: 0, gid: 0 });
    expect(await view.lstat("/dev")).toMatchObject({ uid: 0, gid: 0 });
    expect(await view.stat("/")).toEqual(root);
  });
}

for (const access of ["read", "write", "readwrite"] as const) {
  it(`retains path metadata and virtual identity for ${access} null descriptors`, async () => {
    const backing = new MemoryFileSystem();
    const view = createDeviceFileSystem(backing);
    const expected = await view.stat("/dev/null");
    const descriptor = await view.open("/dev/null", { access });
    const nativeDescriptor = await openFuseFile(view.fuse!, "/dev/null", { flag: "r", access });
    try {
      expect(await descriptor.stat()).toMatchObject({ uid: 0, gid: 0 });
      expect(await descriptor.stat()).toEqual(expected);
      if (access !== "read") expect(await descriptor.write(Uint8Array.of(42), null)).toBe(1);
      if (access !== "write") expect(await descriptor.read(new Uint8Array(1), null)).toBe(0);
      await backing.mkdir("/dev");
      await backing.writeFile("/dev/null", Uint8Array.of(1, 2, 3));
      const observed = await descriptor.stat();
      expect(observed).toEqual(expected);
      (observed as { gid?: number }).gid = 42;
      expect(await descriptor.stat()).toEqual(expected);
      expect(await view.lstat("/dev/null")).toEqual(expected);
      const translator = new PythonStatTranslator();
      const nativeExpected = translator.translate(nativeDescriptor);
      expect(translator.translate({ ino: nativeDescriptor.ino, attr: await view.fuse!.getattr(nativeDescriptor.ino, nativeDescriptor.fh) })).toEqual(nativeExpected);
      const nativeBacking = await resolveFusePath(backing.fuse!, "/dev/null");
      try { expect(translator.translate(nativeBacking).ino).not.toBe(nativeExpected.ino); }
      finally { await nativeBacking.forget(); }
    } finally {
      await descriptor.close();
      await nativeDescriptor.release();
    }
  });
}
