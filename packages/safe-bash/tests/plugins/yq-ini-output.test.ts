import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq quotes INI keys and values on stdout and in files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = JSON.stringify({ "a=b": " alice ", note: "hello # note", message: "first\nsecond" });
  const expected = '`a=b`   = " alice "\nnote    = `hello # note`\nmessage = """first\nsecond"""\n';
  try {
    const result = await shell.exec("yq -p=json -o=ini '.' -", { stdin: input });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    const redirected = await shell.exec("yq -p=json -o=ini '.' - > /output.ini", { stdin: input });
    assert.deepEqual([redirected.exitCode, redirected.stdout, redirected.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.ini")), expected);
    await writeFuseFile(fs, "/input.json", new TextEncoder().encode(input));
    const inplace = await shell.exec("yq -p=json -o=ini -i '.' /input.json");
    assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.json")), expected);
  } finally { await shell.dispose(); }
});
