import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq decodes properties escapes and continuations through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = "first\\ name=caf\\u00e9\\\n  noir  \nempty\n";
  const expected = '{"first name":"cafénoir  ","empty":""}\n';
  try {
    const streamed = await shell.exec("yq -p=props -o=json -I=0 '.' -", { stdin: input });
    assert.deepEqual([streamed.exitCode, streamed.stdout, streamed.stderr], [0, expected, ""]);
    await writeFuseFile(fs, "/input.props", new TextEncoder().encode(input));
    const inplace = await shell.exec("yq -i -p=props -o=json -I=0 '.' /input.props");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.props")), expected);
  } finally { await shell.dispose(); }
});
