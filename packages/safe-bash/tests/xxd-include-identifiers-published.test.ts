import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { xxdCommands } from "../src/commands/xxd/index.js";

test("bundled xxd derives include symbols from UTF-8 filename and explicit name bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xxdCommands());
  try {
    const input = Uint8Array.of(0x41, 0x00, 0xff);
    await writeFuseFile(fs, "/asset-猫.bin", input);
    const stdout = await shell.exec("xxd -i 'asset-猫.bin'");
    assert.equal(stdout.exitCode, 0, stdout.stderr);
    assert.equal(stdout.stderr, "");
    assert.equal(stdout.stdout, "unsigned char asset_____bin[] = {\n  0x41, 0x00, 0xff\n};\nunsigned int asset_____bin_len = 3;\n");
    const outfile = await shell.exec("xxd -i -C -b -t -n '9é' 'asset-猫.bin' 'output-猫.h'");
    assert.equal(outfile.exitCode, 0, outfile.stderr);
    assert.equal(outfile.stderr, "");
    assert.equal(outfile.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output-猫.h")),
      "unsigned char __9__[] = {\n  0b01000001, 0b00000000, 0b11111111, 0b00000000\n};\nunsigned int __9___LEN = 3;\n");
    assert.deepEqual(await readFuseFile(fs, "/asset-猫.bin"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
