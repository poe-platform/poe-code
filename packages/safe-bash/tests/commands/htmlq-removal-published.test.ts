import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled htmlq removes only the first matching node", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<div><span>1</span><span>2</span></div>";
  const expected = "<div><span>2</span></div>\n";
  const result = await shell.exec("htmlq div -r span", { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["div", "-r", "span"]), expected);
});
