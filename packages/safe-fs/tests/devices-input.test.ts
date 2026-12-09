import { mkdirFusePath, symlinkFusePath, removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { statFusePath, readFuseFile, writeFuseFile, readFuseFileStream, openFuseFile, realpathFusePath, readFuseDirectory, iterateFuseDirectory } from '../src/fs/fuse-runtime.js';
import { expect, it, vi, onTestFinished } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

for (const name of ["zero", "random", "urandom"]) {
  it(`${name} supports bounded streams, retained reads and descriptors`, async () => {
    const random = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(buffer => {
      (buffer as Uint8Array).fill(37);
      return buffer;
    });
    try {
      const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
      onTestFinished(() => fs.destroy());
      const path = `/dev/${name}`;
      const expected = name === "zero" ? 0 : 37;
      expect(await statFusePath(fs, path)).toMatchObject({ type: "character", size: 0n });
      const chunks = [];
      for await (const chunk of readFuseFileStream(fs, path, { start: 4, endExclusive: 11, chunkSize: 3 })) chunks.push([...chunk]);
      expect(chunks).toEqual([[expected, expected, expected], [expected, expected, expected], [expected]]);
      const handle = await openFuseFile(fs, path, { flag: 'r' });
      expect(await fs.read(handle.ino, handle.fh, 100n, 4)).toEqual(new Uint8Array(4).fill(expected));
      expect((await fs.read(handle.ino, handle.fh, 0n, 100000)).length).toBeLessThanOrEqual(65536);
      await handle.release();
      await expect(fs.read(handle.ino, handle.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
      const descriptor = await openFuseFile(fs, path, { flag: 'r', access: "readwrite" });
      const buffer = new Uint8Array(4).fill(255);
      buffer.set(await fs.read(descriptor.ino, descriptor.fh, 0n, 4));
      expect(buffer).toEqual(new Uint8Array(4).fill(expected));
      const write = fs.write!(descriptor.ino, descriptor.fh, 0n, new Uint8Array([1, 2]));
      if (name === 'urandom') await expect(write).rejects.toMatchObject({ code: 'EPERM' });
      else expect(await write).toBe(2);
      await descriptor.release();
      await expect(readFuseFile(fs, path, { maxBytes: 10 })).rejects.toMatchObject({ code: "EFBIG" });
    } finally { random.mockRestore(); }
  });

  it(`${name} resolves aliases, rejects traversal, and preserves backing data`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/dev");
    const path = `/dev/${name}`;
    await writeFuseFile(backing, path, new Uint8Array([91]));
    await symlinkFusePath(backing, path, "/alias");
    const fs = createDeviceFuseFileSystem(backing);
    onTestFinished(async () => { await fs.destroy(); await backing.destroy(); });
    expect(await realpathFusePath(fs, "/alias")).toBe(path);
    expect(await statFusePath(fs, "/alias")).toEqual(await statFusePath(fs, path));
    expect((await statFusePath(fs, path)).ino).not.toBe((await statFusePath(fs, "/dev/null")).ino);
    const write = writeFuseFile(fs, "/alias", new Uint8Array([1]));
    if (name === 'urandom') await expect(write).rejects.toMatchObject({ code: 'EPERM' });
    else await write;
    expect(await readFuseFile(backing, path)).toEqual(new Uint8Array([91]));
    await expect(writeFuseFile(fs, path, new Uint8Array(), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(removeFusePath(fs, path)).rejects.toMatchObject({ code: "EBUSY" });
    for (const invalid of [`${path}/`, `${path}/../escaped`, "/alias/../escaped"]) {
      await expect(statFusePath(fs, invalid)).rejects.toMatchObject({ code: "ENOTDIR" });
    }
  });

  it(`${name} fills large bounded streams through device aliases`, async () => {
    const random = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(buffer => {
      expect(buffer!.byteLength).toBeLessThanOrEqual(65536);
      (buffer as Uint8Array).fill(37);
      return buffer;
    });
    const backing = createMemoryFuseFileSystem();
    await symlinkFusePath(backing, `/dev/${name}`, "/alias");
    const fs = createDeviceFuseFileSystem(backing);
    try {
      for (const size of [65536, 65537, 102400, 1048576]) {
        const buffer = new Uint8Array(size).fill(255);
        let count = 0;
        for await (const chunk of readFuseFileStream(fs, '/alias', { endExclusive: size })) {
          expect(chunk.length).toBeLessThanOrEqual(65536);
          buffer.set(chunk, count);
          count += chunk.length;
        }
        expect(count).toBe(size);
        expect(buffer.every(byte => byte === (name === "zero" ? 0 : 37))).toBe(true);
      }
    } finally { await fs.destroy(); await backing.destroy(); random.mockRestore(); }
  });
}

it("large device reads yield to timer cancellation", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(false), 0);
  try {
    await expect(readFuseFile(fs, "/dev/zero", { maxBytes: 1048576, signal: controller.signal })).rejects.toBe(false);
  } finally { clearTimeout(timer); await fs.destroy(); }
});

it("lists all devices without duplicates and accounts for directory limits", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  onTestFinished(() => fs.destroy());
  const entries = ["null", "zero", "random", "urandom"].map(name => ({ name, type: "character" }));
  expect((await readFuseDirectory(fs, "/dev")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type }))).toEqual(entries);
  const iterated = [];
  for await (const entry of iterateFuseDirectory(fs, "/dev")) iterated.push({ name: new TextDecoder().decode(entry.name), type: entry.type });
  expect(iterated).toEqual(entries);
  await expect(readFuseDirectory(fs, "/dev", { maxEntries: 3 })).rejects.toMatchObject({ code: 'EFBIG' });
});

it("infinite device reads yield to cancellation", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const controller = new AbortController();
  const reason = new Error("stop device input");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect((async () => {
      for await (const chunk of readFuseFileStream(fs, "/dev/zero", { signal: controller.signal })) expect(chunk.length).toBeLessThanOrEqual(65536);
    })()).rejects.toBe(reason);
  } finally { clearTimeout(timer); await fs.destroy(); }
});
