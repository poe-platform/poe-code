import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

test("native creation rejects metadata exhaustion without inserting a file", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 7 });
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/first", Uint8Array.of(1));
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(writeFuseFile(fs, "/dir/second", Uint8Array.of(2)), { code: "ENOSPC" });
    assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name)), ["first"]);
    await assert.rejects(statFusePath(fs, "/dir/second"), { code: "ENOENT" });
  }
  await removeFusePath(fs, "/dir/first");
  await writeFuseFile(fs, "/dir/second", Uint8Array.of(2));
  assert.deepEqual(await readFuseFile(fs, "/dir/second"), Uint8Array.of(2));
});

for (const grow of [false, true]) {
  test(`failed writes cannot corrupt later directory insertions, growth=${grow}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/dir", { mode: 0o555 });
    await assert.rejects(writeFuseFile(fs, "/dir/a", Uint8Array.of(1)), { code: "EACCES" });
    await setattrFusePath(fs, "/dir", { mode: 0o755 });
    await mkdirFusePath(fs, "/dir/b_149");
    if (grow) for (let i = 0; i < 70; i++) await mkdirFusePath(fs, `/dir/entry-${i}`);
    await mkdirFusePath(fs, "/dir/a");
    for (const entry of await readFuseDirectory(fs, "/dir"))
      assert.equal((await statFusePath(fs, `/dir/${new TextDecoder().decode(entry.name)}`)).type, "directory");
  });
}

for (const chmod of [false, true]) {
  test(`native appends enforce owner permissions, chmod=${chmod}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/dir");
    const write = () => writeFuseFile(fs, "/dir/file", Uint8Array.of(1), {
      flag: "a", mode: chmod ? 0o666 : 0o402
    });
    await write();
    if (chmod) await setattrFusePath(fs, "/dir/file", { mode: 0o402 });
    await assert.rejects(write(), { code: "EACCES" });
    assert.deepEqual(await readFuseFile(fs, "/dir/file"), Uint8Array.of(1));
  });
}
