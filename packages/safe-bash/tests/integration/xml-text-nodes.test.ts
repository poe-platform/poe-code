import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("published xmllint treats adjacent text and CDATA as one XPath text node", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode('<r>a<![CDATA[b]]>c</r>');
  await writeFuseFile(fs, '/input.xml', input);
  const shell = new Shell({ fs }).use(xmllintCommands()).use(printfCommands());
  try {
    const count = await shell.exec("xmllint --xpath 'count(/r/text())' /input.xml");
    assert.equal(count.exitCode, 0, count.stderr);
    assert.equal(count.stdout, '1\n');
    assert.equal(count.stderr, '');
    const text = await shell.exec('value="$(xmllint --xpath \'string(/r/text())\' /input.xml)"; status=$?; printf \'%s\' "$value"; exit "$status"');
    assert.equal(text.exitCode, 0, text.stderr);
    assert.equal(text.stdout, 'abc');
    assert.equal(text.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/input.xml'), input);
  } finally { await shell.dispose(); }
});
