import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat supports general formatting with upstream zero stripping", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvkitCommands());
  t.after(() => shell.dispose());
  for (const [value, format, stdout] of [
    ["9007199254740993", "%g", "9.0072e+15\n"],
    ["0.0625", "%.3g", "0.0625\n"],
    ["1e23", "%.3g", "1e+23\n"],
    ["10", "%g", "1\n"]
  ]) {
    const result = await shell.exec(`csvstat -y0 --max --decimal-format ${format}`, { stdin: `x\n${value}\n` });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
});
