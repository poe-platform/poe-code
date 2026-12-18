import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

test("published xmllint selects comments, instructions, grouped paths and Unicode names", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xmllintCommands());
  try {
    const result = await shell.exec(
      "xmllint --xpath '//comment() | //processing-instruction() | (//item)[1]/child | //é/@属性' -",
      { stdin: Buffer.from('<root><!--note--><?go yes?><item><child>A</child></item><é 属性="ok"/></root>') }
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '<!--note-->\n<?go yes?>\n<child>A</child>\n 属性="ok"\n');
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

for (const [query, expected] of [
  ["/r/item + 1", "2"],
  ["/r/item = 1", "true"],
  ["/r/item * 2", "2"],
] as const) test(`published xmllint composes location paths: ${query}`, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xmllintCommands());
  try {
    const result = await shell.exec(`xmllint --xpath '${query}' -`, {
      stdin: Buffer.from("<r><item>1</item><item>2</item></r>")
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
