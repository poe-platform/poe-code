import { realpathFusePath, resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, removeFusePath, renameFusePath, rmdirFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { ACCESS_MODES, collectBytes, FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

function code(expected: string) {
  return (error: unknown): boolean => error instanceof FsError && error.code === expected;
}

async function populated() {
  const delegate = createMemoryFuseFileSystem();
  await mkdirFusePath(delegate, "/directory");
  await writeFuseFile(delegate, "/directory/file", new Uint8Array([0, 1, 128, 255]), { mode: 0o755 });
  await symlinkFusePath(delegate, "file", "/directory/symbolic");
  await linkFusePath(delegate, "/directory/file", "/directory/hard");
  return { delegate, filesystem: createReadOnlyFuseFileSystem(delegate) };
}

test("memory conformance: binary reads, directories, metadata, links, and access", async () => {
  const { filesystem } = await populated();
  for (const path of ["/directory/file", "/directory/symbolic", "/directory/hard"]) {
    assert.deepEqual(await readFuseFile(filesystem, path), new Uint8Array([0, 1, 128, 255]));
    assert.equal((await statFusePath(filesystem, path)).type, "file");
    await accessFusePath(filesystem, path, ACCESS_MODES.R_OK | ACCESS_MODES.X_OK);
    await assert.rejects(accessFusePath(filesystem, path, ACCESS_MODES.W_OK), code("EROFS"));
  }
  assert.equal((await statFusePath(filesystem, "/directory/symbolic", {followFinal:false})).type, "symlink");
  assert.equal(await readlinkFusePath(filesystem, "/directory/symbolic").then(name => Buffer.from(name).toString()), "file");
  assert.equal(Buffer.from(await realpathFusePath(filesystem, "/directory/symbolic")).toString(), "/directory/file");
  assert.equal((await statFusePath(filesystem, "/directory/file")).mode, 0o100755);
  assert.deepEqual((await readFuseDirectory(filesystem, "/directory")).map((entry) => Buffer.from(entry.name).toString()).sort(), ["file", "hard", "symbolic"]);
});

test("memory conformance: delegate limits, streaming ranges, and missing paths", async () => {
  const { filesystem } = await populated();
  await assert.rejects(readFuseFile(filesystem, "/directory/file", { maxBytes: 3 }), code("EFBIG"));
  await assert.rejects(readFuseFile(filesystem, "/missing"), code("ENOENT"));
  await assert.rejects(readFuseFile(filesystem, "/directory"), code("EISDIR"));
  await assert.rejects(readlinkFusePath(filesystem, "/directory/file"), code("EINVAL"));
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(filesystem, "/directory/file", { start: 1, endExclusive: 4, chunkSize: 2 })) {
    chunks.push(chunk);
  }
  assert.deepEqual(chunks, [new Uint8Array([1, 128]), new Uint8Array([255])]);
  await assert.rejects(collectBytes(readFuseFileStream(filesystem, "/missing"), { maxBytes: 8 }), code("ENOENT"));
});

test("memory conformance: denied writes cannot mutate files through hard or symbolic aliases", async (context) => {
  let clock = 1000;
  context.mock.method(Date, "now", () => ++clock);
  const { delegate, filesystem } = await populated();
  const beforeFile = await statFusePath(delegate, "/directory/file");
  const beforeEntries = await readFuseDirectory(delegate, "/directory");
  const beforeDirectory = await statFusePath(delegate, "/directory");
  for (const path of ["/directory/file", "/directory/hard", "/directory/symbolic"]) {
    for (const flag of ["w", "wx", "a", "ax"] as const) {
      await assert.rejects(writeFuseFile(filesystem, path, new Uint8Array([9]), { flag }), code(flag.endsWith("x") ? "EEXIST" : "EROFS"));
    }
    await assert.rejects(writeFuseFile(filesystem, path, new Uint8Array([9]), {flag:'a'}), code("EROFS"));
    await assert.rejects(setattrFusePath(filesystem, path, { size: 0n }), code("EROFS"));
    await assert.rejects(setattrFusePath(filesystem, path, {mode:0}), code("EROFS"));
    await assert.rejects(setattrFusePath(filesystem, path, {atimeNs:0n,mtimeNs:0n}), code("EROFS"));
    await assert.rejects(removeFusePath(filesystem, path), code("EROFS"));
    const parent = await resolveFuseParent(filesystem, path);
    try {
      const source = readFuseFileStream(filesystem, "/missing");
      await assert.rejects(filesystem.publish!(parent.ino, parent.name, source, {expected: null}), code("EROFS"));
    } finally { await parent.forget(); }
    await assert.rejects(renameFusePath(filesystem, path, "/moved"), code("EROFS"));
  }
  await assert.rejects(mkdirFusePath(filesystem, "/new-directory", { recursive: true }), code("EROFS"));
  await assert.rejects(removeFusePath(filesystem, "/directory", { recursive: true, force: true }), code("EROFS"));
  await assert.rejects(rmdirFusePath(filesystem, "/directory"), code("EROFS"));
  await assert.rejects(symlinkFusePath(filesystem, "/directory/file", "/new-symbolic"), code("EROFS"));
  await assert.rejects(linkFusePath(filesystem, "/directory/file", "/new-hard"), code("EROFS"));
  assert.deepEqual(await statFusePath(delegate, "/directory/file"), beforeFile);
  assert.deepEqual(await statFusePath(delegate, "/directory"), beforeDirectory);
  assert.deepEqual(await readFuseDirectory(delegate, "/directory"), beforeEntries);
  assert.deepEqual(await readFuseFile(delegate, "/directory/file"), new Uint8Array([0, 1, 128, 255]));
});

test("memory conformance: read results are detached, while external writes remain visible", async () => {
  const { delegate, filesystem } = await populated();
  const snapshot = await readFuseFile(filesystem, "/directory/file");
  snapshot.fill(7);
  for await (const chunk of readFuseFileStream(filesystem, "/directory/file", { chunkSize: 1 })) chunk.fill(9);
  assert.deepEqual(await readFuseFile(delegate, "/directory/file"), new Uint8Array([0, 1, 128, 255]));
  await writeFuseFile(delegate, "/directory/file", new Uint8Array([5]));
  assert.deepEqual(await readFuseFile(filesystem, "/directory/symbolic"), new Uint8Array([5]));
  assert.deepEqual(snapshot, new Uint8Array([7, 7, 7, 7]));
});

test("memory conformance: nested wrappers retain readonly behavior and streaming", async () => {
  const { filesystem } = await populated();
  const nested = createReadOnlyFuseFileSystem(createReadOnlyFuseFileSystem(filesystem));
  assert.deepEqual(await collectBytes(readFuseFileStream(nested, "/directory/file"), { maxBytes: 4 }), new Uint8Array([0, 1, 128, 255]));
  assert.equal((await nested.getattr(nested.root)).atomicPublication, false);
  assert.equal((await filesystem.getattr(filesystem.root)).atomicPublication, false);
  await assert.rejects(writeFuseFile(nested, "/directory/file", new Uint8Array()), code("EROFS"));
});
