import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, Shell, standardCommands } from "../../../src/index.js";

for (const [flags, expected] of [
  ["-n", "-1\n01 a\n1 a\n1 z\n2\n"],
  ["-nr", "2\n1 z\n1 a\n01 a\n-1\n"],
  ["-ns", "-1\n1 z\n01 a\n1 a\n2\n"],
  ["-nrs", "2\n1 z\n01 a\n1 a\n-1\n"],
  ["-nu", "-1\n1 z\n2\n"],
  ["-nru", "2\n1 z\n-1\n"],
] as const) test(`public sort ${flags} preserves numeric tie handling`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  try {
    const result = await shell.exec(`sort ${flags}`, { stdin: "1 z\n2\n01 a\n-1\n1 a\n" });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.stdout, expected);
  } finally { await shell.dispose(); }
});

for (const delimiter of [10, 0]) test(`numeric cache owns reused Buffer input, delimiter=${delimiter}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from([50, 255, delimiter, 49, 128, delimiter]);
  await writeFuseFile(fs, "/input", bytes);
  const core = fs;
  const entry = await core.lookup(core.root, Buffer.from("input"));
  const original = core.read;
  const allocation = Buffer.alloc(12, 255);
  const view = allocation.subarray(5, 7);
  let reads = 0;
  core.read = async (ino, fh, offset, size, options) => {
    if (ino !== entry.ino) return original(ino, fh, offset, size, options);
    reads++;
    if (offset === BigInt(bytes.length)) { allocation.fill(0); return new Uint8Array(); }
    const chunk = bytes.subarray(Number(offset), Number(offset) + Math.min(view.length, size));
    view.set(chunk);
    return view.subarray(0, chunk.length);
  };
  const shell = new Shell({ fs: fs }).use(standardCommands());
  try {
    const result = await shell.exec(`sort ${delimiter === 0 ? "-nz" : "-n"} -o /output /input`);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.from([49, 128, delimiter, 50, 255, delimiter]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), bytes);
    assert.ok(reads >= 3);
    assert.ok(allocation.every(byte => byte === 0));
  } finally { await core.forget(entry.ino, 1); await shell.dispose(); }
});

test("numeric cache has no cross-invocation values", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  try {
    for (const stdin of ["2\n1\n", "4\n3\n", "2\n1\n"]) {
      const result = await shell.exec("sort -n", { stdin });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdin.split("\n").filter(Boolean).reverse().join("\n") + "\n");
    }
  } finally { await shell.dispose(); }
});
