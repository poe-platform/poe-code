import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

for (const command of ["dos2unix", "unix2dos"]) {
  test(`${command} quiet UTF-16 failure stays silent and preserves the input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from("\ufeffA\ud800", "utf16le");
    await writeFuseFile(fs, "/input", input);
    const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(lineEndingCommands());
    try {
      const file = await shell.exec(`${command} -q input`);
      assert.deepEqual({ exitCode: file.exitCode, stdout: file.stdout, stderr: file.stderr }, {
        exitCode: 0, stdout: "", stderr: "",
      });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
      const stream = await shell.exec(`${command} -q -r`, { stdin: input });
      assert.deepEqual({ exitCode: stream.exitCode, stdout: stream.stdout, stderr: stream.stderr }, {
        exitCode: 0, stdout: "A", stderr: "",
      });
    } finally { await shell.dispose(); }
  });
}
