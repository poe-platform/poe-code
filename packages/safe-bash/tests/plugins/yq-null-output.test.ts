import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

// Null and empty-string spelling follows Mike Farah yq 4.54.3.
for (const [format, expected] of [
  ["props", "name = null\nempty = \nliteral = null\nsection.name = null\n"],
  ["ini", "name    = null\nempty   = \nliteral = null\n\n[section]\nname = null\n"],
]) test(`bundled yq preserves null spelling in ${format} output`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = JSON.stringify({ name: null, empty: "", literal: "null", section: { name: null } });
  try {
    const result = await shell.exec(`yq -p=json -o=${format} '.' -`, { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    const redirected = await shell.exec(`yq -p=json -o=${format} '.' - > /output`, { stdin: input });
    assert.deepEqual([redirected.exitCode, redirected.stdout, redirected.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), expected);
    await writeFuseFile(fs, "/input.json", new TextEncoder().encode(input));
    const inplace = await shell.exec(`yq -p=json -o=${format} -i '.' /input.json`);
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.json")), expected);
  } finally { await shell.dispose(); }
});
