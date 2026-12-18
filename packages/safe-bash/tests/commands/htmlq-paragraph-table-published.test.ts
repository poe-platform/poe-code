import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq keeps paragraph tables only in quirks mode", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  for (const [doctype, expected] of [["", "ABC\n"], ["<!doctype html>", "A\n"]]) {
    const stdin = doctype + "<p>A<table><tr><td>B</table>C";
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), ["p", "-t"]), expected);
    const result = await shell.exec("htmlq p -t", { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
