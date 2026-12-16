import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [flag, expected] of [
  ["-C", "00000000  61 62 63                                          |abc|\n00000003\n"],
  ["-b", "0000000 141 142 143" + " ".repeat(52) + "\n0000003\n"],
]) {
  test(`bundled util-linux hd ${flag} writes only the requested format`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(hexdumpCommands({ dialect: "util-linux" }));
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/input", Buffer.from("abc"));
    const result = await shell.exec(`hd ${flag} /input > /output`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), expected);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "abc");
  });
}
