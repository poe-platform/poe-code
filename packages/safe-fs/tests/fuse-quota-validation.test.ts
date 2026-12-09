import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import type { FuseStat } from "../src/contracts/fuse.js";
const bytes = (text: string) => new TextEncoder().encode(text);

for (const name of ["maxBytes", "maxFileBytes", "maxOpenFiles", "maxScanEntries", "maxScanDepth"] as const) {
  test(`quota refuses null ${name} rather than disabling the limit`, () => {
    expect(() => Reflect.apply(createQuotaFuseFileSystem, undefined, [createMemoryFuseFileSystem(), { [name]: null }])).toThrow(RangeError);
  });
}

for (const operation of ["create", "write"] as const) test(`quota preserves inherited cancellation during ${operation}`, async () => {
  const raw = createMemoryFuseFileSystem(), controller = new AbortController();
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8 });
  raw.readdir = async (_ino, _dh, _offset, _maximum, controls) => {
    controller.abort(false);
    expect(controls?.signal?.aborted).toBe(true);
    return { entries: [], eof: true };
  };
  class Options { readonly flag = "wx" as const; get signal() { return controller.signal; } }
  try {
    await expect(operation === "create" ? quota.create!(quota.root, bytes("file"), new Options()) : writeFuseFile(quota, "/file", bytes("x"), new Options())).rejects.toBe(false);
    await expect(statFusePath(raw, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await quota.destroy(); await raw.destroy(); }
});

for (const reason of [false, 0, "", null]) test(`canceled directory replies are not inspected: ${JSON.stringify(reason)}`, async () => {
  const raw = createMemoryFuseFileSystem(), controller = new AbortController();
  const scoped = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
  let inspected = 0;
  raw.readdir = async () => { controller.abort(reason); return { entries: [{ get name() { inspected++; return bytes("a"); }, type: "file", nextOffset: 1n }], eof: true }; };
  const dh = await scoped.opendir(scoped.root);
  try {
    await expect(scoped.readdir(scoped.root, dh, 0n, 1, { signal: controller.signal })).rejects.toBe(reason);
    expect(inspected).toBe(0);
  } finally { await scoped.releasedir(scoped.root, dh); await scoped.destroy(); await raw.destroy(); }
});

for (const method of ["write", "append", "setattr"] as const) for (const size of [-1n, -1, 3.5, NaN, undefined, null]) {
  test(`quota refuses malformed size ${String(size)} before ${method}`, async () => {
    const raw = createMemoryFuseFileSystem(); await writeFuseFile(raw, "/file", bytes("abc"));
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: 6 });
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const stat = await raw.getattr(file.ino, file.fh);
    const metadata = vi.spyOn(raw, "getattr").mockResolvedValue({ ...stat, size } as FuseStat);
    const writes = vi.spyOn(raw, "write"), appends = vi.spyOn(raw, "append"), resizes = vi.spyOn(raw, "setattr");
    try {
      await expect(method === "write" ? quota.write!(file.ino, file.fh, 3n, bytes("d"))
        : method === "append" ? quota.append!(file.ino, file.fh, bytes("d"))
        : quota.setattr!(file.ino, { size: 4n }, file.fh)).rejects.toMatchObject({ code: "EIO" });
      expect(writes).not.toHaveBeenCalled(); expect(appends).not.toHaveBeenCalled(); expect(resizes).not.toHaveBeenCalled();
    } finally { metadata.mockRestore(); await file.release(); await quota.destroy(); await raw.destroy(); }
  });
}
