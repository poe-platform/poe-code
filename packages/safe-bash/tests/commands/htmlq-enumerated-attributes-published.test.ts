import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq uses HTML attribute case defaults and explicit flags", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = '<input type="TEXT"><p lang="EN"></p><svg type="TEXT"></svg>';
  for (const [selector, expected] of [
    ["input[type=text]", '<input type="TEXT">\n'],
    ["input[type=text s]", ""],
    ["[lang=en]", '<p lang="EN"></p>\n'],
    ["svg[type=text]", ""],
    ["svg[type=text i]", '<svg type="TEXT"></svg>\n']
  ] as const) {
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), [selector]), expected, selector);
    const result = await shell.exec(`htmlq '${selector}'`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
});
