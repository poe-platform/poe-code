import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool renders JPEG HTML dumps directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const jpeg = new Uint8Array(Buffer.from("ffd8ffe000104a46494600010200000100010000ffe1010e4578696600004d4d002a000000080006011a00050000000100000056011b0005000000010000005e012800030000000100010000013b00020000000d0000006602130003000000010001000087690004000000010000007400000000000000010000000100000001000000014120262042203c426c75653e00000008829a000500000001000000da829d000500000001000000e28827000300000001006400009000000700000004303233329003000200000014000000ea910100070000000401020300920a000500000001000000fea001000300000001ffff000000000000000000010000007d0000000e00000005323032343a30313a33312032333a33303a3030000000003200000001fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004c0001010000000000000000000000000000000701010100000000000000000000000000000507100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008000803012200021100031100ffda000c03010002110311003f008e00bf8b7fffd9", "hex"));
  await writeFuseFile(fs, "/image.jpg", jpeg);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const command = "exiftool -htmlDump100 -ISO image.jpg";
  let direct = "";
  for (const script of [command, 'value=$(' + command + '); exiftool -p "$value" image.jpg']) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("<!DOCTYPE HTML"));
    assert.ok(result.stdout.includes("<pre>-0064\n"));
    assert.ok(result.stdout.includes("ExifIFD-02 ISO"));
    assert.ok(result.stdout.includes("<tr><td>ISO</td><td>100</td></tr>"));
    if (direct) assert.equal(result.stdout, direct);
    else direct = result.stdout;
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), jpeg);
});
