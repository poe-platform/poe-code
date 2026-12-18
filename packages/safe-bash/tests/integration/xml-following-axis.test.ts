import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

test("published xmllint follows attributes and namespaces through their owner's children", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xmllintCommands());
  try {
    const result = await shell.exec(
      `xmllint --xpath 'concat(count(//item[1]/@id/following::n), ",", count(//item[1]/namespace::xml/following::n), ",", count(//item[1]/following::n))' -`,
      { stdin: Buffer.from('<r><item id="a"><n>A</n></item><item id="b"><n>B</n></item></r>') }
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2,2,1\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
