import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq decodes sparse properties arrays through Shell and in-place conversion", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = "0=root\nitems.0.name=alice\nitems.2.name=bob\n";
  const expected = { "0": "root", items: [{ name: "alice" }, null, { name: "bob" }] };
  try {
    const result = await shell.exec("yq -p=props -o=json -I=0 '.' -", { stdin: input });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.deepEqual(JSON.parse(result.stdout), expected);
    await writeFuseFile(fs, "/input.props", new TextEncoder().encode(input));
    const inplace = await shell.exec("yq -p=props -o=json -I=0 -i '.' /input.props");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/input.props"))), expected);
  } finally { await shell.dispose(); }
});
