import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createUnix2dosCommand, evalSyncLineEndings } from "./index.js";

test("the dos2unix entry point doubles only Unix breaks through both unix2dos paths", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const input = Buffer.from("dos\r\nunix\n");
  const expected = "dos\r\nunix\r\n\r\n";
  try {
    const result = await createUnix2dosCommand().execute({
      command: "unix2dos", args: ["-l"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input; } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: expected, stderr: "",
    });
    assert.deepEqual(evalSyncLineEndings("unix2dos", input, ["-l"]), new Uint8Array(Buffer.from(expected)));
  } finally { await fs.destroy(); }
});
