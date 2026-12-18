import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq closes the paragraph before xmp raw text", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<p>A<xmp>B</xmp>C";
  assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["p", "-t"]), "A\n");
  const result = await shell.exec("htmlq p -t", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "A\n");
});
