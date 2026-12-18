import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq decodes nth identifiers while preserving numeric token boundaries", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = "<p>A</p><p>B</p>";
  for (const [formula, expected] of [["\\6e ", "A\nB\n"], ["2\\6e-1", "A\n"]]) {
    const selector = `p:nth-child(${formula})`;
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), [selector, "-t"]), expected);
    const result = await shell.exec(`htmlq '${selector}' -t`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  const rejected = await shell.exec("htmlq 'p:nth-child(\\31)' -t", { stdin });
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout, "");
  assert.ok(rejected.stderr.includes("E_SELECTOR"));
});
