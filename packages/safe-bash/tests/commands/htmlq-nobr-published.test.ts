import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq closes an in-scope nobr before opening another", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<nobr>A<nobr>B</nobr>C";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["nobr", "-t"]), "A\nB\n");
  const text = await shell.exec("htmlq nobr -t", { stdin });
  assert.equal(text.exitCode, 0);
  assert.equal(text.stderr, "");
  assert.equal(text.stdout, "A\nB\n");
  const body = await shell.exec("htmlq body", { stdin });
  assert.equal(body.exitCode, 0);
  assert.equal(body.stderr, "");
  assert.equal(body.stdout, "<body><nobr>A</nobr><nobr>B</nobr>C</body>\n");
});
