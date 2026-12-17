import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { xqCommands } from "../../src/commands/xq/index.js";

test("published xq forces singleton lists and filters selected-depth XML items", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xqCommands());
  try {
    const forced = await shell.exec("xq --xml-force-list item -c .", {
      stdin: Buffer.from("<r><item>one</item></r>"),
    });
    assert.equal(forced.exitCode, 0, forced.stderr);
    assert.equal(forced.stdout, '{"r":{"item":["one"]}}\n');
    assert.equal(forced.stderr, "");
    const items = await shell.exec("xq --xml-item-depth 2 -r .name", {
      stdin: Buffer.from("<r><item><name>one</name></item><item><name>two</name></item></r>"),
    });
    assert.equal(items.exitCode, 0, items.stderr);
    assert.equal(items.stdout, "one\ntwo\n");
    assert.equal(items.stderr, "");
    const unchanged = await shell.exec("xq -r .r.item", {
      stdin: Buffer.from("<r><item>one</item></r>"),
    });
    assert.equal(unchanged.exitCode, 0, unchanged.stderr);
    assert.equal(unchanged.stdout, "one\n");
    assert.equal(unchanged.stderr, "");
  } finally { await shell.dispose(); }
});
