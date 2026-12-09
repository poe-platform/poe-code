import assert from "node:assert/strict";
import { test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

function hash(name: string): number {
  let value = 5381;
  for (let i = 0; i < name.length; i++) {
    value = (((value & 0x1fffff) * 33) ^ name.charCodeAt(i)) & 0x3fffffff;
  }
  return value;
}

function bucketNames(): string[] {
  const buckets = new Map<number, string>();
  for (let a = 33; a <= 126 && buckets.size < 128; a++) {
    if (a === 47 || a === 46) continue;
    for (let b = 33; b <= 126 && buckets.size < 128; b++) {
      if (b === 47 || b === 46) continue;
      const name = String.fromCharCode(a, b);
      if (!buckets.has(hash(name) & 127)) buckets.set(hash(name) & 127, name);
    }
  }
  assert.equal(buckets.size, 128);
  return [...buckets.values()];
}


test("native directory probes terminate after repeated LIFO deletions", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const payload = Uint8Array.of(7);
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/anchor", payload);
  for (let round = 0; round < 3; round++) {
    for (const name of bucketNames()) {
      await writeFuseFile(fs, `/dir/${name}`, payload);
      await removeFusePath(fs, `/dir/${name}`);
    }
    await assert.rejects(statFusePath(fs, "/dir/missing"), { code: "ENOENT" });
    await assert.rejects(readFuseFile(fs, "/dir/missing"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/dir/anchor"), payload);
    assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name)), ["anchor"]);
    await writeFuseFile(fs, "/dir/created", payload);
    await renameFusePath(fs, "/dir/created", "/dir/renamed");
    await removeFusePath(fs, "/dir/renamed");
  }
  await removeFusePath(fs, "/dir/anchor");
  await writeFuseFile(fs, "/dir/after-clear", payload);
  assert.deepEqual(await readFuseFile(fs, "/dir/after-clear"), payload);
});

test("concurrent native writes preserve live entries after LIFO churn", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const payload = Uint8Array.of(9);
  await mkdirFusePath(fs, "/dir");
  for (let i = 0; i < 64; i++) await writeFuseFile(fs, `/dir/pool-${i}`, payload);
  for (let i = 0; i < 64; i++) await removeFusePath(fs, `/dir/pool-${i}`);
  await writeFuseFile(fs, "/dir/anchor", payload);
  const names = bucketNames();
  for (let i = 0; i < 96; i++) {
    await writeFuseFile(fs, `/dir/${names[i]!}`, payload);
    await removeFusePath(fs, `/dir/${names[i]!}`);
  }
  const batch = names.slice(96);
  await Promise.all(batch.map(name => writeFuseFile(fs, `/dir/${name}`, payload)));
  assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["anchor", ...batch].sort());
  for (const name of ["anchor", ...batch]) assert.deepEqual(await readFuseFile(fs, `/dir/${name}`), payload);
  await assert.rejects(statFusePath(fs, "/dir/missing"), { code: "ENOENT" });
});
