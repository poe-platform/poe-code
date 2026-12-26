import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

for (const format of ["csv", "tsv"]) test(`bundled yq decodes empty ${format} cells as null`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const delimiter = format === "csv" ? "," : "\t";
  const input = `name${delimiter}note\nalice${delimiter}\n`;
  const expected = '[{"name":"alice","note":null}]\n';
  try {
    const result = await shell.exec(`yq -p=${format} -o=json -I=0 '.' -`, { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    await writeFuseFile(fs, `/input.${format}`, new TextEncoder().encode(input));
    const inplace = await shell.exec(`yq -p=${format} -o=json -I=0 -i '.' /input.${format}`);
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/input.${format}`)), expected);
  } finally { await shell.dispose(); }
});
