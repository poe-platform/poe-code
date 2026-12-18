import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq saturates nth integer tokens in sync and streamed execution", async t => {
  const stdin = "<p>A</p><p>B</p>", selector = "p:nth-child(2147483648n+1)";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), [selector, "-t"]), "A\n");
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(`htmlq '${selector}' -t`, { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "A\n");
  assert.equal(result.stderr, "");
});
