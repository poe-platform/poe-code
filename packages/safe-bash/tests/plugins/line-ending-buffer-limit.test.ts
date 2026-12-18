import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, lineEndingCommands, Shell } from "../../src/index.js";

for (const maxBufferedBytes of [8, 12]) {
  test(`bundled line-ending conversion budgets its output copy: ${maxBufferedBytes}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(lineEndingCommands({
      limits: { chunkSize: 4, maxBufferedBytes },
    }));
    try {
      const result = await shell.exec("dos2unix", { stdin: "ABCD" });
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
        maxBufferedBytes === 8
          ? { exitCode: 1, stdout: "", stderr: "dos2unix: buffered bytes limit exceeded\n" }
          : { exitCode: 0, stdout: "ABCD", stderr: "" });
    } finally { await shell.dispose(); }
  });
}
