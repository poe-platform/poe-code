import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

test("xmllint uses decimal numeric strings inside XPath expressions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    const before = await readFuseDirectory(fs, "/");
    const result = await shell.exec(
      `xmllint --xpath 'concat(string(1000000000000000000000), ":", 0.0000001, ":", 1.23456789)' -`,
      { stdin: Buffer.from("<r/>") }
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1000000000000000000000:0.0000001:1.23456789\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  } finally { await shell.dispose(); }
});

test("xmllint limits the expanded decimal string before emitting output", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(xmllintCommands({ limits: { maxOutputBytes: 21 } }));
  try {
    const result = await shell.exec(
      `xmllint --xpath 'concat(1000000000000000000000, "")' -`,
      { stdin: Buffer.from("<r/>") }
    );
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxOutputBytes/);
  } finally { await shell.dispose(); }
});
