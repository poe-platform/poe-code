import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq applies default language case folding only to HTML", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const stdin = '<p lang="EN"></p><svg lang="EN"></svg><math lang="EN"></math>';
  for (const [selector, expected] of [
    ["[lang=en]", '<p lang="EN"></p>\n'],
    ["svg[lang=en i]", '<svg lang="EN"></svg>\n'],
    ["math[lang=en s]", ""]
  ] as const) {
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), [selector]), expected);
    const result = await shell.exec(`htmlq '${selector}'`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
