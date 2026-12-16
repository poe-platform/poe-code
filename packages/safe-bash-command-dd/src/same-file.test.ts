import assert from "node:assert/strict";
import test from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";
import { evalSyncDd } from "./sync.js";

for (const output of ["/input", "/alias", "/output"]) {
  test(`synchronous named copies defer before filesystem access: ${output}`, () => {
    const fs = createFsFromVolume(Volume.fromJSON({ "/input": "abcd", "/output": "keep" }));
    fs.linkSync("/input", "/alias");
    const operations: string[] = [];
    const result = evalSyncDd(undefined, ["if=/input", `of=${output}`, "status=none"], path => {
      operations.push("read");
      return new Uint8Array(fs.readFileSync(path) as Buffer);
    }, (path, data) => {
      operations.push("write");
      fs.writeFileSync(path, data);
      return true;
    });
    assert.equal(result, undefined);
    assert.deepEqual(operations, []);
    assert.equal(fs.readFileSync("/input", "utf8"), "abcd");
    assert.equal(fs.readFileSync("/output", "utf8"), "keep");
  });
}

// The command contract opens input, then truncates output, then starts reading.
for (const [name, extra, expected] of [
  ["truncate", [], ""],
  ["zero count", ["count=0"], ""],
  ["preserve", ["conv=notrunc"], "abcd"],
  ["overlapping blocks", ["conv=notrunc", "bs=1", "seek=1", "count=3"], "aaaa"],
] as const) {
  test(`named copy ${name} observes retained file identity`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input", bytes("abcd"));
      await linkFusePath(fs, "/input", "/hardlink");
      await symlinkFusePath(fs, "/input", "/symlink");
      for (const output of ["/input", "/hardlink", "/symlink"]) {
        await writeFuseFile(fs, "/input", bytes("abcd"));
        const result = await run(["if=/input", `of=${output}`, "status=none", ...extra], undefined, { fs });
        assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
        assert.deepEqual(await readFuseFile(fs, "/input"), bytes(expected));
        assert.deepEqual(await readFuseFile(fs, output), bytes(expected));
      }
      await writeFuseFile(fs, "/input", bytes("abcd"));
      const result = await run(["if=/input", "of=/output", "status=none"], undefined, { fs });
      assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcd"));
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes("abcd"));
    } finally { await fs.destroy(); }
  });
}

test("synchronous input-only and output-only copies remain available", () => {
  const fs = createFsFromVolume(Volume.fromJSON({ "/input": "abcd" }));
  assert.equal(evalSyncDd(undefined, ["if=/input", "bs=1", "count=2", "status=none"],
    path => new Uint8Array(fs.readFileSync(path) as Buffer)), "ab");
  assert.equal(evalSyncDd(bytes("XY"), ["of=/output", "status=none"], undefined,
    (path, data) => { fs.writeFileSync(path, data); return true; }), "");
  assert.equal(fs.readFileSync("/output", "utf8"), "XY");
});
