import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat truncates exact Decimals through integer formats", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvkitCommands());
  t.after(() => shell.dispose());
  for (const [value, format, stdout] of [
    ["9007199254740993", "%d", "9007199254740993\n"],
    ["-9007199254740993.9", "%i", "-9007199254740993\n"],
    ["12.9999999999999999", "%d", "12\n"]
  ]) {
    const result = await shell.exec(`csvstat -y0 --max --decimal-format ${format}`, { stdin: `x\n${value}\n` });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
});
