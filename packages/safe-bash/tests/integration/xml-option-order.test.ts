import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";

for (const [command, stdout, stderr, exitCode] of [
  ["xmllint /input.xml --xpath 'string(/root)'", "value\n", "", 0],
  ["xmllint /input.xml --noout", "", "", 0],
  ["xmllint /input.xml --shell", "", "xmllint: unsupported option --shell; see the xmllint package's supported XML profile\n", 2]
] as const) test(`published xmllint option profile: ${command}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xml", new TextEncoder().encode("<root>value</root>"));
  const shell = new Shell({ fs }).use(xmllintCommands());
  try {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  } finally { await shell.dispose(); }
});
