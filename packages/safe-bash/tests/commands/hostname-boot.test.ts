import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname boot mode initializes and preserves shell identity", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  try {
    const result = await shell.exec("hostname '' && hostname --bo --fi=/missing && hostname && hostname named && hostname -bF/empty && hostname --sh");
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: "localhost\nnamed\n", stderr: "",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/hostname")), "named\n");
    const missing = await shell.exec("hostname -F /missing");
    assert.deepEqual({ exitCode: missing.exitCode, stdout: missing.stdout, stderr: missing.stderr }, {
      exitCode: 1, stdout: "", stderr: "hostname: No such file or directory\n",
    });
  } finally {
    await shell.dispose();
  }
});
