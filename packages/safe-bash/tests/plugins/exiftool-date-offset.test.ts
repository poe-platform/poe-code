import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool leaves unzoned dates unchanged for signed offset-only shifts", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  // ExifTool 13.59: DateTimeOriginal 2024:01:31 23:30:00 has no timezone.
  const input = new Uint8Array(Buffer.from("ffd8ffe000104a46494600010200000100010000ffe101084578696600004d4d002a000000080006011a00050000000100000056011b0005000000010000005e012800030000000100010000013b0002000000070000006602130003000000010001000087690004000000010000006e00000000000000010000000100000001000000014b656570657200000008829a000500000001000000d4829d000500000001000000dc8827000300000001006400009000000700000004303233329003000200000014000000e4910100070000000401020300920a000500000001000000f8a001000300000001ffff000000000000000000010000007d0000000e00000005323032343a30313a33312032333a33303a3030000000003200000001fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004c0001010000000000000000000000000000000701010100000000000000000000000000000507100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008000803012200021100031100ffda000c03010002110311003f008e00bf8b7fffd9", "hex"));
  await writeFuseFile(fs, "/image.jpg", input);
  for (const assignment of ["-DateTimeOriginal+=-1:30", "-DateTimeOriginal-=-1:30"]) {
    const result = await shell.exec(`exiftool '${assignment}' image.jpg`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "    0 image files updated\n    1 image files unchanged\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
    await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
  }
});
