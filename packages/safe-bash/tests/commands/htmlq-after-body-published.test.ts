import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq selects trailing HTML comments without document comments", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<html><head></head><body>A</body><!--B--></html><!--C-->";
  const expected = "<html><head></head><body>A</body><!--B--></html>\n";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["html"]), expected);
  const result = await shell.exec("htmlq html", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});
