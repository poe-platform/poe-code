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
