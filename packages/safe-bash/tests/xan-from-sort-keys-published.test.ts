import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, xanCommands } from "../src/index.js";

test("bundled Xan sorts the complete inferred schema through the public Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xanCommands());
  try {
    for (const [format, input, expected] of [
      ["json", '[{"b":2},{"a":1}]', "a,b\n,2\n1,\n"],
      ["jsonl", '{"b":2}\n{"a":1}\n', "a,b\n,2\n1,\n"],
      ["json", '[{"z":{"b":2}},{"z":{"a":1}}]', "z.a,z.b\n,2\n1,\n"],
    ]) {
      await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
      const result = await shell.exec(`xan from -f ${format} --sort-keys input`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
