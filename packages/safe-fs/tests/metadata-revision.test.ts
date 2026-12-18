import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, openFuseFile, readFuseFile, renameFusePath, setattrFusePath, statFusePath, writeFuseFile } from "../src/runtime-core.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";

it("certifies stable pathname metadata and invalidates it for external mutations", async () => {
  const fs = createMemoryFuseFileSystem();
  const scoped = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  try {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", new Uint8Array([1]));
    let revision = fs.metadataRevision;
    expect(revision).toBeDefined();
    expect({ ...fs }.metadataRevision).toBeUndefined();
    expect({ ...scoped }.metadataRevision).toBeUndefined();
    await statFusePath(scoped, "/dir/file");
    expect(scoped.metadataRevision).toBe(revision);
    for (const mutate of [
      () => writeFuseFile(fs, "/dir/file", new Uint8Array()),
      () => setattrFusePath(fs, "/dir/file", { mode: 0o600 }),
      () => readFuseFile(fs, "/dir/file"),
      () => renameFusePath(fs, "/dir", "/moved"),
    ]) {
      await mutate();
      expect(fs.metadataRevision).toBeDefined();
      expect(fs.metadataRevision).not.toBe(revision);
      expect(scoped.metadataRevision).toBe(fs.metadataRevision);
      revision = fs.metadataRevision;
    }
  } finally {
    await scoped.destroy();
    expect(scoped.metadataRevision).toBeUndefined();
    await fs.destroy();
    expect(fs.metadataRevision).toBeUndefined();
  }
});

it("invalidates observations made while a publication is awaiting bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  let revision: object | undefined;
  const source = { async *[Symbol.asyncIterator]() {
    revision = fs.metadataRevision;
    expect(revision).toBeDefined();
    yield new Uint8Array([1]);
  } };
  try {
    const published = await fs.publish!(fs.root, new TextEncoder().encode("file"), source, { expected: null });
    expect(fs.metadataRevision).not.toBe(revision);
    await fs.forget(published.ino, 1);
  } finally { await fs.destroy(); }
});

it("invalidates reads through existing handles and deferred mode restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new Uint8Array([1]));
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    try {
      const revision = fs.metadataRevision;
      await fs.read!(file.ino, file.fh, 0n, 1);
      expect(fs.metadataRevision).not.toBe(revision);
    } finally { await file.release(); }
    const directory = await fs.mkdir!(fs.root, new TextEncoder().encode("dir"), 0o700, { restoreMode: 0o755 });
    const revision = fs.metadataRevision;
    await directory.modeRestore!.restore();
    expect(fs.metadataRevision).not.toBe(revision);
    await fs.forget(directory.ino, 1);
  } finally { await fs.destroy(); }
});

it("forwards revisions through static device views but not live descriptor views", async () => {
  const fs = createMemoryFuseFileSystem();
  const devices = createDeviceFuseFileSystem(fs);
  const descriptors = createDeviceFuseFileSystem(fs, { get: () => undefined, keys: () => [] });
  try {
    expect(devices.metadataRevision).toBe(fs.metadataRevision);
    expect(descriptors.metadataRevision).toBeUndefined();
    const revision = devices.metadataRevision;
    await writeFuseFile(fs, "/file", new Uint8Array([1]));
    expect(devices.metadataRevision).not.toBe(revision);
    expect(devices.metadataRevision).toBe(fs.metadataRevision);
    expect({ ...devices }.metadataRevision).toBeUndefined();
  } finally {
    await descriptors.destroy();
    await devices.destroy();
    expect(devices.metadataRevision).toBeUndefined();
    await fs.destroy();
  }
});
