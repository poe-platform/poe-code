import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";
import { evalSyncDd } from "./sync.js";

// Recorded GNU dd results; no reference subprocess is needed at test time.
for (const [operands, expected] of [
  [["seek=1B"], "\0XY"],
  [["seek=2B"], "\0\0XY"],
  [["seek=2", "oflag=seek_bytes"], "\0\0XY"],
  [["seek=1B", "count=0"], ""],
  [["seek=2B", "count=0"], ""],
  [["seek=2", "oflag=seek_bytes", "count=0"], ""],
  [["seek=3B"], "ABCXY"],
  [["seek=4B"], "ABCDXY"],
  [["seek=3B", "count=0"], "ABC"],
  [["seek=1"], "ABCXY"],
  [["seek=1", "count=0"], "ABC"],
  [["seek=2B", "conv=notrunc"], "ABXYEFGH"],
  [["seek=2B", "conv=notrunc", "count=0"], "ABCDEFGH"],
] as const) {
  test(`named output byte seek: ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", bytes("XY"));
      await writeFuseFile(fs, "/out", bytes("ABCDEFGH"));
      await linkFusePath(fs, "/out", "/alias");
      const result = await run(["if=/in", "of=/out", "bs=3", "status=none", ...operands], undefined, { fs });
      assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/out"), bytes(expected));
      assert.deepEqual(await readFuseFile(fs, "/alias"), bytes(expected));
      assert.deepEqual(await readFuseFile(fs, "/in"), bytes("XY"));
    } finally { await fs.destroy(); }
  });

  test(`synchronous output byte seek: ${operands.join(" ")}`, () => {
    let output: Uint8Array = bytes("ABCDEFGH");
    const result = evalSyncDd(bytes("XY"), ["of=/out", "bs=3", "status=none", ...operands],
      () => output, (_path, data) => { output = data; return true; });
    assert.equal(result, "");
    assert.deepEqual(output, bytes(expected));
  });
}

for (const [operands, expected] of [
  [["seek=2B"], "XY"],
  [["seek=2B", "count=0"], ""],
  [["seek=2B", "conv=notrunc"], "ABCDEFGHXY"],
  [["seek=3B"], "ABCXY"],
] as const) {
  test(`append output byte seek: ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/out", bytes("ABCDEFGH"));
      const result = await run(["of=/out", "bs=3", "oflag=append", "status=none", ...operands], bytes("XY"), { fs });
      assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/out"), bytes(expected));
    } finally { await fs.destroy(); }
  });
}
