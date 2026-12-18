import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq retains hidden inputs inside tables", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<table><input type=HiDdEn><tr><td>A</table>";
  const expected = '<table><input type="HiDdEn"><tbody><tr><td>A</td></tr></tbody></table>\n';
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["table"]), expected);
  const result = await shell.exec("htmlq table", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});
