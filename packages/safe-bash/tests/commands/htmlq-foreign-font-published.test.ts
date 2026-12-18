import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq breaks foreign font content into HTML siblings", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<svg><font color=red>X</font></svg>";
  const expected = '<body><svg></svg><font color="red">X</font></body>\n';
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["body"]), expected);
  const result = await shell.exec("htmlq body", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
  const text = await shell.exec("htmlq -t 'body > font'", { stdin });
  assert.equal(text.exitCode, 0);
  assert.equal(text.stderr, "");
  assert.equal(text.stdout, "X\n");
});
