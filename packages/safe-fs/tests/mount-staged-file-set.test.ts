import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile, statFusePath, resolveFusePublicationTarget } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";

const bytes = (name: string) => new TextEncoder().encode(name);
async function fixture() {
  const root = createMemoryFuseFileSystem(), leaf = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mounted", core: leaf, readOnly: false }]);
  await mkdirFusePath(fs, "/mounted/db");
  await writeFuseFile(fs, "/mounted/db/embeddings.db", Uint8Array.of(1));
  await writeFuseFile(fs, "/mounted/db/embeddings.db-wal", Uint8Array.of(2));
  const target = await resolveFusePublicationTarget(fs, "/mounted/db/embeddings.db");
  const options = { expected: target.entry?.attr.revision ?? null, ancestors: target.ancestors, remove: [
    { parent: target.parent, name: bytes("embeddings.db-wal"), expected: (await statFusePath(fs, "/mounted/db/embeddings.db-wal")).revision! },
    { parent: target.parent, name: bytes("embeddings.db-journal"), expected: null },
  ] };
  return { fs, target, options, async close() { await target.forget(); await fs.destroy(); await root.destroy(); await leaf.destroy(); } };
}

it("mounted source sets publish and retire companions in one backend commit", async () => {
  const { fs, target, options, close } = await fixture();
  try {
    const result = await fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(3)), options);
    expect(result.attr.revision).toBe((await statFusePath(fs, "/mounted/db/embeddings.db")).revision);
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db")).toEqual(Uint8Array.of(3));
    await expect(statFusePath(fs, "/mounted/db/embeddings.db-wal")).rejects.toMatchObject({ code: "ENOENT" });
    await fs.forget(result.ino, 1);
  } finally { await close(); }
});
it("publishes an independent backup snapshot through a mounted parent", async () => {
  const { fs, target, options, close } = await fixture();
  try {
    const original = await fs.lookup(target.parent, target.name);
    const result = await fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(3)), {
      ...options, remove: [], backup: { parent: target.parent, name: bytes("embeddings.db.bak"), expected: null },
    });
    const backup = await fs.lookup(target.parent, bytes("embeddings.db.bak"));
    expect(backup.ino).not.toBe(original.ino);
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db.bak")).toEqual(Uint8Array.of(1));
    await fs.forget(original.ino, 1); await fs.forget(result.ino, 1); await fs.forget(backup.ino, 1);
  } finally { await close(); }
});
for (const conflict of ["database", "wal", "journal"]) it(`mounted source-set ${conflict} conflicts preserve all other entries`, async () => {
  const { fs, target, options, close } = await fixture();
  try {
    await writeFuseFile(fs, "/mounted/db/embeddings.db" + (conflict === "database" ? "" : "-" + conflict), Uint8Array.of(9));
    await expect(fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(3)), options)).rejects.toMatchObject({ code: "EAGAIN" });
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db")).toEqual(Uint8Array.of(conflict === "database" ? 9 : 1));
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db-wal")).toEqual(Uint8Array.of(conflict === "wal" ? 9 : 2));
  } finally { await close(); }
});
it("mounted source sets reject cross-mount companions before acquiring a producer", async () => {
  const { fs, target, options, close } = await fixture(); let started = false;
  try {
    const source = (async function* () { started = true; yield Uint8Array.of(3); })();
    await expect(fs.publish!(target.parent, target.name, source, {
      ...options, remove: [{ parent: fs.root, name: bytes("foreign"), expected: null }],
    })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(started).toBe(false);
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db")).toEqual(Uint8Array.of(1));
  } finally { await close(); }
});
it("mounted source-set cancellation leaves the source set untouched", async () => {
  const { fs, target, options, close } = await fixture();
  try {
    const controller = new AbortController(); controller.abort(false);
    await expect(fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(3)), { ...options, signal: controller.signal })).rejects.toBe(false);
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db")).toEqual(Uint8Array.of(1));
  } finally { await close(); }
});
for (const name of ["embeddings.db", "embeddings.db-wal", "../other"]) it(`mounted publication rejects invalid companion ${name}`, async () => {
  const { fs, target, options, close } = await fixture();
  try {
    await expect(fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(3)), {
      ...options, remove: [...options.remove, { parent: target.parent, name: bytes(name), expected: name === "embeddings.db" ? options.expected : name === "embeddings.db-wal" ? options.remove[0]!.expected : null }],
    })).rejects.toMatchObject({ code: "EINVAL" });
    expect(await readFuseFile(fs, "/mounted/db/embeddings.db")).toEqual(Uint8Array.of(1));
  } finally { await close(); }
});
it("only one mounted publication of the same acquired source versions commits", async () => {
  const { fs, target, options, close } = await fixture();
  try {
    const results = await Promise.allSettled([3, 4].map(value => fs.publish!(target.parent, target.name, toByteSource(Uint8Array.of(value)), options)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "EAGAIN" } });
    for (const result of results) if (result.status === "fulfilled") await fs.forget(result.value.ino, 1);
  } finally { await close(); }
});
