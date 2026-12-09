import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile, readFuseFileStream, statFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
const bytes = (value: string) => new TextEncoder().encode(value);
for (const operation of ["read", "write"] as const) {
  it(`confines ${operation} while a guest renames a symlink over its admitted path`, async () => {
    const backing = createMemoryFuseFileSystem(), hidden = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/out"); await mkdirFusePath(backing, "/private");
    await writeFuseFile(backing, "/private/secret", bytes("protected")); await writeFuseFile(backing, "/out/target", bytes("allowed"));
    const entered = deferred(), release = deferred();
    let armed = false;
    const root = { ...backing };
    if (operation === "read") root.read = async (...args) => { if (armed) { entered.resolve(); await release.promise; } return backing.read(...args); };
    else root.write = async (...args) => { if (armed) { entered.resolve(); await release.promise; } return backing.write!(...args); };
    const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/private", core: hidden, readOnly: true }]);
    try {
      await symlinkFusePath(fs, "/private/secret", "/out/escape");
      await expect(readFuseFile(fs, "/out/escape")).rejects.toMatchObject({ code: "EACCES" });
      armed = true;
      const pending = operation === "write" ? writeFuseFile(fs, "/out/target", bytes("injected")) : readFuseFile(fs, "/out/target");
      await entered.promise;
      await renameFusePath(fs, "/out/escape", "/out/target"); release.resolve();
      const result = await pending;
      if (operation === "read") expect(result).toEqual(bytes("allowed"));
      expect(await readFuseFile(backing, "/private/secret")).toEqual(bytes("protected"));
      await expect(readFuseFile(fs, "/out/target")).rejects.toMatchObject({ code: "EACCES" });
    } finally { release.resolve(); await fs.destroy(); await backing.destroy(); await hidden.destroy(); }
  });
}

it("allows a mount stream to supply another write", async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, "/source", bytes("content"));
  const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  try {
    await writeFuseFile(fs, "/destination", readFuseFileStream(fs, "/source"));
    expect(await readFuseFile(fs, "/destination")).toEqual(bytes("content"));
  } finally { await fs.destroy(); await backing.destroy(); }
});

it("mount read streams do not hold namespace locks while the consumer is paused", async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, "/archive", new Uint8Array(200_000));
  await mkdirFusePath(backing, "/out"); await writeFuseFile(backing, "/other", Uint8Array.of(1));
  const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  try {
    const stream = readFuseFileStream(fs, "/archive", { chunkSize: 65_536 });
    let length = (await stream.next()).value!.length;
    await rmdirFusePath(fs, "/out"); await renameFusePath(fs, "/other", "/renamed");
    for await (const chunk of stream) length += chunk.length;
    expect(length).toBe(200_000);
    expect(await statFusePath(backing, "/renamed")).toMatchObject({ type: "file" });
    await expect(statFusePath(backing, "/out")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); await backing.destroy(); }
});

it("mount streams retain their inode when a guest reroutes the path between pulls", async () => {
  const backing = createMemoryFuseFileSystem(), hidden = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/out"); await writeFuseFile(backing, "/out/target", new Uint8Array(200_000));
  const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/private", core: hidden, readOnly: false }]);
  try {
    await writeFuseFile(fs, "/private/secret", bytes("protected")); await symlinkFusePath(fs, "/private/secret", "/out/escape");
    const stream = readFuseFileStream(fs, "/out/target", { chunkSize: 65_536 });
    let length = (await stream.next()).value!.length;
    await renameFusePath(fs, "/out/escape", "/out/target");
    for await (const chunk of stream) { expect(chunk.every(value => value === 0)).toBe(true); length += chunk.length; }
    expect(length).toBe(200_000);
    await expect(readFuseFile(fs, "/out/target")).rejects.toMatchObject({ code: "EACCES" });
  } finally { await fs.destroy(); await backing.destroy(); await hidden.destroy(); }
});

it("cancels a namespace mutation without preventing later mutations", async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, "/source", Uint8Array.of(1));
  const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  try {
    const controller = new AbortController(), reason = new Error("cancel rename"); controller.abort(reason);
    await expect(renameFusePath(fs, "/source", "/destination", { signal: controller.signal })).rejects.toBe(reason);
    await renameFusePath(fs, "/source", "/destination");
    expect(await readFuseFile(fs, "/destination")).toEqual(Uint8Array.of(1));
  } finally { await fs.destroy(); await backing.destroy(); }
});
