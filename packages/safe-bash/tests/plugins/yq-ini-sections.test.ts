import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq retains repeated INI sections through Shell and in-place conversion", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = "[group]\na=1\n[group]\nb=2\n";
  const expected = '{"group":{"a":"1","b":"2"}}\n';
  try {
    const result = await shell.exec("yq -p=ini -o=json -I=0 '.' -", { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    await writeFuseFile(fs, "/input.ini", new TextEncoder().encode(input));
    const inplace = await shell.exec("yq -p=ini -o=json -I=0 -i '.' /input.ini");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.ini")), expected);
  } finally { await shell.dispose(); }
});
