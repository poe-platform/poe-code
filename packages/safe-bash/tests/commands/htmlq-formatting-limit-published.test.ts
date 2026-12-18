import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq reconstructs only three equivalent formatting entries", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<p><b><b><b><b>X</p>Y";
  const expected = "<body><p><b><b><b><b>X</b></b></b></b></p><b><b><b>Y</b></b></b></body>\n";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["body"]), expected);
  const result = await shell.exec("htmlq body", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});
