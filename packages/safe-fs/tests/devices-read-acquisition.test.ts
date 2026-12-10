import { expect, it } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

for (const phase of ["open", "fileInfo", "read-getter"] as const) {
  for (const reason of [false, 0, "", null]) {
    it(`owns DeviceFS ${phase} acquisition aborted with ${JSON.stringify(reason)} without reading`, async () => {
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/input", Uint8Array.of(65, 10));
      const controller = new AbortController();
      const returning = deferred(), cleanup = deferred();
      const open = backing.openSnapshot!, info = backing.fileInfo!, release = backing.release;
      const secondary = new Error("secondary cleanup failure");
      let opens = 0, reads = 0, releases = 0, settled = false;
      backing.openSnapshot = async (...args) => {
        opens++; const fh = await open(...args);
        if (phase === "open") controller.abort(reason);
        return fh;
      };
      backing.fileInfo = async (...args) => {
        if (phase === "fileInfo") controller.abort(reason);
        return info(...args);
      };
      Object.defineProperty(backing, "read", { get() {
        if (phase === "read-getter") controller.abort(reason);
        return async () => { reads++; throw new Error("canceled acquisition admitted a read"); };
      } });
      backing.release = async (...args) => {
        releases++; returning.resolve(); await cleanup.promise;
        await release(...args); throw secondary;
      };
      const view = createDeviceFuseFileSystem(backing);
      const iterator = readFuseFileStream(view, "/input", { signal: controller.signal });
      const operation = iterator.next().then(
        value => { settled = true; return { value }; },
        error => { settled = true; return { error }; },
      );
      try {
        await returning.promise;
        expect(opens).toBe(1); expect(reads).toBe(0); expect(releases).toBe(1); expect(settled).toBe(false);
        const closed = iterator.return(undefined).then(value => ({ value }), error => ({ error }));
        cleanup.resolve();
        expect(await operation).toEqual({ error: reason });
        if (phase === "open") {
          expect(await closed).toEqual({ value: { done: true, value: undefined } });
          await expect(view.destroy()).rejects.toBe(secondary);
        } else {
          expect(await closed).toEqual({ error: secondary });
          await view.destroy();
        }
        expect(releases).toBe(1);
      } finally { cleanup.resolve(); await operation; await backing.destroy(); }
    });
  }
}

for (const phase of ["open", "fileInfo", "read-getter"] as const) {
  it(`does not read after DeviceFS close during ${phase} acquisition`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", Uint8Array.of(65, 10));
    const returning = deferred(), cleanup = deferred();
    const open = backing.openSnapshot!, info = backing.fileInfo!, release = backing.release;
    let close: Promise<IteratorResult<Uint8Array>> | undefined;
    let reads = 0, releases = 0, settled = false;
    backing.openSnapshot = async (...args) => {
      const fh = await open(...args);
      if (phase === "open") close = iterator.return(undefined);
      return fh;
    };
    backing.fileInfo = async (...args) => {
      if (phase === "fileInfo") close = iterator.return(undefined);
      return info(...args);
    };
    Object.defineProperty(backing, "read", { get() {
      if (phase === "read-getter") close = iterator.return(undefined);
      return async () => { reads++; return Uint8Array.of(66); };
    } });
    backing.release = async (...args) => { releases++; returning.resolve(); await cleanup.promise; await release(...args); };
    const view = createDeviceFuseFileSystem(backing);
    const iterator = readFuseFileStream(view, "/input");
    const operation = iterator.next().then(value => { settled = true; return value; });
    try {
      await returning.promise;
      expect(reads).toBe(0); expect(settled).toBe(false);
      cleanup.resolve();
      expect(await operation).toEqual({ done: true, value: undefined });
      await close;
      expect(releases).toBe(1);
    } finally { cleanup.resolve(); await operation; await close; await view.destroy(); await backing.destroy(); }
  });
}

it("reads the DeviceFS method getter once per read and preserves its receiver", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", Uint8Array.of(65));
  const release = backing.release;
  let gets = 0, reads = 0, releases = 0;
  Object.defineProperty(backing, "read", { get() {
    gets++;
    return async function(this: typeof backing) {
      expect(this).toBe(backing); reads++; return Uint8Array.of(65);
    };
  } });
  backing.release = async (...args) => { releases++; await release(...args); };
  const view = createDeviceFuseFileSystem(backing);
  const iterator = readFuseFileStream(view, "/input");
  try {
    expect(await iterator.next()).toEqual({ done: false, value: Uint8Array.of(65) });
    expect(gets).toBe(1); expect(reads).toBe(1);
  } finally { await iterator.return(undefined); await view.destroy(); await backing.destroy(); }
  expect(releases).toBe(1);
});

for (const reason of [false, 0, "", null]) {
  it(`does not read an acquired DeviceFS handle after abort ${JSON.stringify(reason)}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", Uint8Array.of(65, 10));
    const controller = new AbortController();
    const read = backing.read, release = backing.release;
    let reads = 0, releases = 0;
    backing.read = async (...args) => { reads++; return read(...args); };
    backing.release = async (...args) => { releases++; await release(...args); };
    const view = createDeviceFuseFileSystem(backing);
    const iterator = readFuseFileStream(view, "/input", { signal: controller.signal, chunkSize: 1 });
    expect(await iterator.next()).toEqual({ done: false, value: Uint8Array.of(65) });
    controller.abort(reason);
    try {
      await expect(iterator.next()).rejects.toBe(reason);
      expect(reads).toBe(1); expect(releases).toBe(1);
    } finally { await iterator.return(undefined); await view.destroy(); await backing.destroy(); }
    expect(releases).toBe(1);
  });
}
