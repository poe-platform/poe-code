import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { expandCommands } from "../../src/commands/expand/index.js";

test("published expand preserves initial conversion after Unicode blanks through Shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(expandCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=C.UTF-8 expand --initial", {
    stdin: "\u3000\tX\tY\n\u2003\tX\n\u00a0\tX",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "\u3000      X\tY\n\u2003       X\n\u00a0\tX");
  const byteLocale = await shell.exec("LC_ALL=C expand -i", { stdin: "\u3000\tX" });
  assert.equal(byteLocale.exitCode, 0, byteLocale.stderr);
  assert.equal(byteLocale.stderr, "");
  assert.equal(byteLocale.stdout, "\u3000\tX");
});
