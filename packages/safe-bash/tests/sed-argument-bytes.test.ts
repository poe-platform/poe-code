import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed preserves ANSI-literal program bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, input, expected] of [
    ["sed $'s/\\xff/Z/g'", "61ff610a", "615a610a"],
    ["sed -e $'s/a/\\xff/g'", "610a", "ff0a"],
    ["sed --expression=$'y/a/\\xff/'", "610a", "ff0a"],
  ] as const) {
    const result = await shell.exec(`LC_ALL=C ${script}`, { stdin: Buffer.from(input, "hex") });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected);
  }
});
