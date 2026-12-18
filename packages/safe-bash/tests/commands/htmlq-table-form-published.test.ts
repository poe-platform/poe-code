import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq inserts an empty form without capturing table rows", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<table><form><tr><td>A</table>B";
  const expected = '<body><table><form></form><tbody><tr><td>A</td></tr></tbody></table>B</body>\n';
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["body"]), expected);
  const result = await shell.exec("htmlq body", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});
