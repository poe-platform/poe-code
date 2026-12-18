import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const safe of [false, true]) test(`bundled hexdump preserves the safe offset boundary: ${safe}`, async t => {
  const start = 9007199254740991n - (safe ? 32n : 0n);
  const fs = createMemoryFuseFileSystem();
  const payload = new Uint8Array(32).fill(65);
  await writeFuseFile(fs, "/virtual", payload);
  const getattr = fs.getattr.bind(fs), open = fs.open.bind(fs);
  const reads: [bigint, number][] = [];
  fs.getattr = async (...args) => ({ ...await getattr(...args), size: start + 32n });
  fs.openReadRange = (ino, offset, end, controls) => {
    assert.deepEqual([offset, end], [start, start + 32n]);
    return open(ino, { access: "read", ...controls });
  };
  fs.read = async (_ino, _fh, offset, count) => { reads.push([offset, count]); return payload; };
  const shell = new Shell({ fs }).use(hexdumpCommands({ limits: { maxInputBytes: 32 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec(`hexdump -vC -s ${start} -n32 /virtual`);
  const row = "  41 41 41 41 41 41 41 41  41 41 41 41 41 41 41 41  |AAAAAAAAAAAAAAAA|\n";
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], safe
    ? [0, "1fffffffffffdf" + row + "1fffffffffffef" + row + "1fffffffffffff\n", ""]
    : [1, "", "hexdump: offset exceeds safe integer range\n"]);
  assert.deepEqual(reads, [[start, 32]]);
});
