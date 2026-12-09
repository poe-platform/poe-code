import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test("file handles reserve metadata and release permits another open", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("f"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("kept"));
  await assert.rejects(fs.open(file.ino), { code: "ENOSPC" });
  await assert.rejects(fs.create!(fs.root, bytes("f"), { flag: "w" }), { code: "ENOSPC" });
  assert.equal((await fs.getattr(file.ino)).size, 4n);
  await fs.release(file.ino, file.fh);
  const fh = await fs.open(file.ino);
  assert.equal(new TextDecoder().decode(await fs.read(file.ino, fh, 0n, 4)), "kept");
  await fs.release(file.ino, fh);
  await assert.rejects(fs.release(file.ino, fh), { code: "EBADF" });
  await fs.forget(file.ino, 1);
  await fs.destroy();
});

test("create admits its handle before adding a name and refunds failed admission", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 3 });
  await assert.rejects(fs.create!(fs.root, bytes("f"), { flag: "wx" }), { code: "ENOSPC" });
  await assert.rejects(fs.lookup(fs.root, bytes("f")), { code: "ENOENT" });
  const dir = await fs.mkdir!(fs.root, bytes("d"), 0o755);
  await fs.forget(dir.ino, 1);
  await fs.destroy();
});

test("create preserves permission refusal when its handle budget is full", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("f"), { flag: "wx" });
  await fs.setattr!(file.ino, { mode: 0 });
  await assert.rejects(fs.create!(fs.root, bytes("f"), { flag: "w" }), { code: "EACCES" });
  await fs.release(file.ino, file.fh);
  await fs.forget(file.ino, 1);
  await fs.destroy();
});

test("anonymous files charge both inode and handle until final retirement", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 3 });
  const file = await fs.createAnonymous!(fs.root, 0o600);
  await assert.rejects(fs.open(file.ino), { code: "ENOSPC" });
  await fs.forget(file.ino, 1);
  await fs.release(file.ino, file.fh);
  const next = await fs.createAnonymous!(fs.root, 0o600);
  await fs.release(next.ino, next.fh);
  await fs.forget(next.ino, 1);
  await fs.destroy();
  const tight = createMemoryFuseFileSystem({ maxMetadataUnits: 2 });
  await assert.rejects(tight.createAnonymous!(tight.root, 0o600), { code: "ENOSPC" });
  const dh = await tight.opendir(tight.root);
  await tight.releasedir(tight.root, dh);
  await tight.destroy();
});

test("directory handles share the metadata budget and refund only once", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 2 });
  const dh = await fs.opendir(fs.root);
  await assert.rejects(fs.opendir(fs.root), { code: "ENOSPC" });
  await assert.rejects(fs.open(fs.root), { code: "ENOSPC" });
  await fs.releasedir(fs.root, dh);
  await assert.rejects(fs.releasedir(fs.root, dh), { code: "EBADF" });
  const fh = await fs.open(fs.root);
  await fs.release(fs.root, fh);
  await fs.destroy();
});

test("publication refuses a source without acquiring it when metadata is full", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 1 });
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return { async next() { return { done: true as const, value: undefined }; } }; } };
  await assert.rejects(fs.publish!(fs.root, bytes("f"), source, { expected: null }), { code: "ENOSPC" });
  assert.equal(acquired, 0);
  await assert.rejects(fs.lookup(fs.root, bytes("f")), { code: "ENOENT" });
  await fs.destroy();
});

test.each(["failure", "cancellation", "success"] as const)("pending publication charges metadata and refunds after %s", async outcome => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  const file = await fs.create!(fs.root, bytes("f"), { flag: "wx" });
  await fs.release(file.ino, file.fh);
  const revision = (await fs.getattr(file.ino)).revision!;
  const abort = new AbortController();
  const failure = new Error("source failed");
  let acquired!: () => void;
  const started = new Promise<void>(resolve => { acquired = resolve; });
  let resume!: () => void;
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  let returned = 0;
  const source = { async *[Symbol.asyncIterator]() {
    try {
      acquired();
      await resumed;
      if (outcome === "failure") throw failure;
      yield bytes("new");
    } finally { returned++; }
  } };
  const publication = fs.publish!(fs.root, bytes("f"), source, {
    expected: revision, preserveIdentity: true, signal: abort.signal,
  });
  await started;
  await assert.rejects(fs.open(file.ino), { code: "ENOSPC" });
  const settled = outcome === "success" ? publication : assert.rejects(publication, error => error === failure);
  if (outcome === "cancellation") abort.abort(failure);
  resume();
  const result = await settled;
  if (result) await fs.forget(result.ino, 1);
  assert.equal(returned, 1);
  const fh = await fs.open(file.ino);
  await fs.release(file.ino, fh);
  await fs.forget(file.ino, 1);
  await fs.destroy();
});
