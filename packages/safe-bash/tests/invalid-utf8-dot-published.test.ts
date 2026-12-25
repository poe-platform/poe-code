import assert from "node:assert/strict";
import { test } from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { nlCommands } from "../src/commands/nl/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed and nl exclude invalid bytes from UTF-8 dot matches", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands()).use(nlCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [command, input, expected] of [
    ["LC_ALL=C.UTF-8 sed 's/./X/g'", "61ff620a", "58ff580a"],
    ["LC_ALL=C sed 's/./X/g'", "61ff620a", "5858580a"],
    ["LC_ALL=C.UTF-8 nl -w1 -s'|' -bp^.$", "ff0ac3a90a", "2020ff0a317cc3a90a"],
  ]) {
    const result = await shell.exec(command!, { stdin: Buffer.from(input!, "hex") });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected, command);
  }
});
