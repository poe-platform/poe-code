import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq closes omitted ruby annotation tags", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<ruby>A<rt>B<rt>C</ruby>";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["rt", "-t"]), "B\nC\n");
  const result = await shell.exec("htmlq rt -t", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "B\nC\n");
});
