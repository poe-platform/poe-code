import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, xanCommands } from "../src/index.js";

test("bundled Xan accepts CRLF continuations in inline and file scripts", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xanCommands());
  const input = new TextEncoder().encode("value\na\nb\n");
  const script = "select value |\\\r\ncount";
  const scriptBytes = new TextEncoder().encode(script);
  try {
    await writeFuseFile(fs, "/data.csv", input);
    await writeFuseFile(fs, "/script.xan", scriptBytes);
    for (const command of [`xan run '${script}' data.csv`, "xan run -f script.xan data.csv"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2\n", ""]);
    }
    assert.deepEqual(await readFuseFile(fs, "/data.csv"), input);
    assert.deepEqual(await readFuseFile(fs, "/script.xan"), scriptBytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
