import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";

test("bundled hexdump reads virtual format files and redirects each layout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/layout", new TextEncoder().encode('# hex then text\n\n2/1 "%02x" "\\n"\n2/1 "%c" "\\n"'));
  const shell = new Shell({ fs }).use(hexdumpCommands());
  try {
    const result = await shell.exec("hexdump --format-file=layout > output", { stdin: "ABCD" });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "4142\nAB\n4344\nCD\n");
    const missing = await shell.exec("hexdump -f absent", { stdin: "AB" });
    assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr], [1, "", "hexdump: absent: No such file or directory\n"]);
  } finally { await shell.dispose(); }
});
