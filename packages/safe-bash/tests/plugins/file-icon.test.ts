import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file reports ICO directory metadata and preserves MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    const bytes = Buffer.from(
      "00000100010001010000010018003000000016000000280000000100000002000000"
      + "0100180000000000000000000000000000000000000000000000000000000000ff0000000000", "hex");
    await writeFuseFile(fs, "/input", bytes);
    for (const [options, expected] of [["-b", "MS Windows icon resource - 1 icon, 1x1, 24 bits/pixel\n"],
      ["-bi", "image/vnd.microsoft.icon; charset=binary\n"]] as const) {
      const result = await shell.exec(`file ${options} /input`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
    const stdin = (async function* () { for (const byte of bytes) yield Uint8Array.of(byte); })();
    const result = await shell.exec("file -b -", { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "MS Windows icon resource - 1 icon, 1x1, 24 bits/pixel\n");
  } finally { await shell.dispose(); }
});
