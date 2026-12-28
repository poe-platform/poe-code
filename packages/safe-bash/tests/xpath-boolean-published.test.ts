import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { xmllintCommands } from "../src/commands/xmllint/index.js";
import { Shell } from "../src/shell/index.js";

for (const stored of [false, true]) test(`published xmllint compares node sets with Booleans (stored=${stored})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    for (const [xml, expression, expected] of [
      ['<r><a>0</a></r>', '/r/a > false()', 'true'],
      ['<r/>', '/r/a <= false()', 'true'],
      ['<r><a>word</a></r>', 'true() <= /r/a', 'true'],
      ['<r><a>0</a><a>word</a></r>', 'count(/r/a[. > false()])', '2'],
      ['<r/>', '0 > false()', 'false'],
      ['<r/>', '2 > true()', 'true'],
    ] as const) {
      const result = await shell.exec(`xmllint ${stored ? "--nsclean" : ""} --xpath '${expression}' -`, { stdin: xml });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n", expression);
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
