import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncHtmlq, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq retains frameset structure and selects HTML image aliases", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  for (const [stdin, selector, expected] of [
    ['<frameset><frame src=x></frameset>', 'html', '<html><head></head><frameset><frame src="x"></frameset></html>\n'],
    ['<image src=x>', 'img', '<img src="x">\n'],
    ['<svg><image href=x /></svg>', 'image', '<image href="x"></image>\n']
  ] as const) {
    assert.equal(evalSyncHtmlq(new TextEncoder().encode(stdin), [selector]), expected);
    const result = await shell.exec(`htmlq ${selector}`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
