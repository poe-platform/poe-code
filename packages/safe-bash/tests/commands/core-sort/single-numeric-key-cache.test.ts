import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

for (const delimiter of [10, 0]) test(`single numeric key owns reused Buffer views, delimiter=${delimiter}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from([255, 58, 50, delimiter, 128, 58, 49, delimiter]);
  await writeFuseFile(fs, "/input", bytes);
  const core = fs;
  const entry = await core.lookup(core.root, Buffer.from("input"));
  const original = core.read;
  const allocation = Buffer.alloc(19, 255);
  const view = allocation.subarray(7, 9);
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
    const result = await shell.exec(`sort ${delimiter === 0 ? "-z" : ""} -t: -k2,2n -o /output /input`);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.from([128, 58, 49, delimiter, 255, 58, 50, delimiter]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), bytes);
    assert.ok(reads >= 3);
    assert.ok(allocation.every(byte => byte === 0));
  } finally { await core.forget(entry.ino, 1); await shell.dispose(); }
});

test("single numeric key descriptors never cross invocations", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  try {
    for (const stdin of ["a 2\nb 1\n", "a 4\nb 3\n", "a 2\nb 1\n"]) {
      const result = await shell.exec("sort -k2,2n", { stdin });
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdin.split("\n").filter(Boolean).reverse().join("\n") + "\n");
    }
  } finally { await shell.dispose(); }
});
