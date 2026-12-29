import assert from "node:assert/strict";
import { endianness } from "node:os";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const options of [{}, { dialect: "util-linux" as const }]) {
  test(`bundled hexdump preserves NaN signs through fragmented stdin and redirection: ${JSON.stringify(options)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(hexdumpCommands(options));
    t.after(() => shell.dispose());
    const words = ["ffc00000", "fff8000000000000", "ff800001", "fff0000000000001"].map(hex => {
      const word = Buffer.from(hex, "hex");
      return endianness() === "LE" ? word.reverse() : word;
    });
    const stdin = (async function* () {
      for (const byte of Buffer.concat(words)) yield Uint8Array.of(byte);
    })();
    const result = await shell.exec('hexdump -e \'1/4 "%+8E|" 1/8 "%- 8g\\n"\' > /output', { stdin });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "    -NAN|-nan    \n    -NAN|-nan    \n");
  });
}
