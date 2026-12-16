import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";
import { evalSyncLineEndings } from "./sync.js";

// unix2dos manual: --newline converts only Unix line breaks to two DOS line breaks.
const input = "dos\r\nunix\ncr\rend\r\n";
const expected = "dos\r\nunix\r\n\r\ncr\rend\r\n";

for (const chunkSize of [1, 16]) {
  test(`unix2dos --newline doubles only Unix breaks across ${chunkSize}-byte chunks`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      const result = await createLineEndingExecutor("unix2dos", { limits: { chunkSize } })({
        command: "unix2dos", args: ["--newline"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          const bytes = Buffer.from(input);
          for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
        } },
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
        exitCode: 0, stdout: expected, stderr: "",
      });
    } finally { await fs.destroy(); }
  });
}

test("synchronous unix2dos -l preserves DOS breaks and doubles Unix breaks", () => {
  assert.deepEqual(evalSyncLineEndings("unix2dos", Buffer.from(input), ["-l"]), new Uint8Array(Buffer.from(expected)));
  assert.deepEqual(evalSyncLineEndings("unix2dos", Buffer.from(input), []), new Uint8Array(Buffer.from("dos\r\nunix\r\ncr\rend\r\n")));
});

test("unix2dos -l new-file conversion preserves the original", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const result = await createLineEndingExecutor("unix2dos", {})({
      command: "unix2dos", args: ["-q", "-l", "-n", "input", "output"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), expected);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
  } finally { await fs.destroy(); }
});
