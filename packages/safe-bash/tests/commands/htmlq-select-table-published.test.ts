import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq closes select and reprocesses the next table cell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<table><tr><td><select><option>A<td>B</table>";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["td", "-t"]), "A\nB\n");
  const result = await shell.exec("htmlq td -t", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "A\nB\n");
});
