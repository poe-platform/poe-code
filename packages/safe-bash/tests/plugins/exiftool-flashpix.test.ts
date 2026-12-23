import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads split FlashPix summaries through shell composition", async t => {
  // SummaryInformation split at stream byte 40, with no image pixels needed.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe2003a465058520000010001000000a8002f000500530075006d006d0061007200790049006e0066006f0072006d006100740069006f006e000000"
    + "ffe2003746505852000002000000000000feff0000060002000000000000000000000000000000000001000000e0859ff2f94f6810ab910800"
    + "ffe2008f465058520000020000000000282b27b3d930000000780000000500000001000000300000000200000038000000040000004c00000006000000580000000e0000007000000002000000e40400001e0000000b000000426c756520636861727400001e000000030000004a6f00001e0000000e0000004c6f63616c20666978747572650000000300000003000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/split.jpg", bytes);
  const result = await shell.exec("exiftool -j -G1 -n -Title -Author -Pages split.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "split.jpg", "FlashPix:Title": "Blue chart", "FlashPix:Author": "Jo", "FlashPix:Pages": 3 }]);
  const substituted = await shell.exec('title=$(exiftool -s3 -Title split.jpg); exiftool -p "$title" split.jpg');
  assert.deepEqual({ exitCode: substituted.exitCode, stdout: substituted.stdout, stderr: substituted.stderr },
    { exitCode: 0, stdout: "Blue chart\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/split.jpg"), bytes);
});
