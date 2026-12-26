import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq escapes properties keys and values through Shell and in-place conversion", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = JSON.stringify({ "section name": { "key=:": " first\nsecond C:\\path " } });
  const expected = "section\\ name.key\\=\\: = \\ first\\nsecond C:\\\\path \n";
  try {
    const result = await shell.exec("yq -p=json -o=props '.' -", { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    await writeFuseFile(fs, "/input.json", new TextEncoder().encode(input));
    const inplace = await shell.exec("yq -p=json -o=props -i '.' /input.json");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.json")), expected);
  } finally { await shell.dispose(); }
});
