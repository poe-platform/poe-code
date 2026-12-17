import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("xxd binary dumps round trip through a shell pipeline and emit terminated C arrays", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.of(0, 65, 128, 255, 10, 66, 67);
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs, cwd: "/" }).use(xxdCommands());
  try {
    const result = await shell.exec("xxd -b input | xxd -r -b > restored");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/restored"), input);
    const include = await shell.exec("xxd -i -b -t -n data -l 2 input");
    assert.equal(include.exitCode, 0, include.stderr);
    assert.equal(include.stderr, "");
    assert.equal(include.stdout, "unsigned char data[] = {\n  0b00000000, 0b01000001\n};\nunsigned int data_len = 2;\n");
    const terminated = await shell.exec("xxd -i -t -n data restored");
    assert.equal(terminated.exitCode, 0, terminated.stderr);
    assert.equal(terminated.stderr, "");
    assert.equal(terminated.stdout, "unsigned char data[] = {\n  0x00, 0x41, 0x80, 0xff, 0x0a, 0x42, 0x43, 0x00\n};\nunsigned int data_len = 7;\n");
  } finally {
    await shell.dispose();
  }
});
