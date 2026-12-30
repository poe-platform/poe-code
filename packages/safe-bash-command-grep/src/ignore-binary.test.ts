import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { type ByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

// Recorded GNU grep 3.11, LC_ALL=C. A late NUL discards this file's
// count and selection, but leaves already-streamed output intact.
const lateBinary = "hit\n" + "other\n".repeat(20000) + "tail\0\n";

async function run(args: string[], data: string, chunkSize: number, stdin?: ByteSource) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/data", Buffer.from(data));
    await writeFuseFile(fs, "/text", Buffer.from("hit\n"));
    await writeFuseFile(fs, "/miss", Buffer.from("other\n"));
    const read = fs.read.bind(fs);
    fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
    const bytes = Buffer.from(data);
    const result = await createGrepCommand().execute({
      command: "grep", args, cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: stdin ?? (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
      })(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const option of ["-I", "--binary-files=without-match"]) {
  for (const chunkSize of [17, 65536]) {
    for (const [files, stdout, exitCode] of [
      [["data"], "0\n", 1],
      [["data", "text"], "data:0\ntext:1\n", 0],
      [["text", "data"], "text:1\ndata:0\n", 0],
      [["miss", "data"], "miss:0\ndata:0\n", 1],
      [[], "0\n", 1],
    ] as const) test(`grep ${option} resets late binary counts ${JSON.stringify(files)} with ${chunkSize}-byte reads`, async () => {
      assert.deepEqual(await run([option, "-c", "hit", ...files], lateBinary, chunkSize), { exitCode, stdout, stderr: "" });
    });

    for (const [files, stdout, exitCode] of [
      [["data"], "hit\n", 1],
      [["text", "data"], "text:hit\ndata:hit\n", 0],
      [["data", "text"], "data:hit\ntext:hit\n", 0],
    ] as const) test(`grep ${option} retains streamed output ${JSON.stringify(files)} with ${chunkSize}-byte reads`, async () => {
      assert.deepEqual(await run([option, "hit", ...files], lateBinary, chunkSize), { exitCode, stdout, stderr: "" });
    });
  }

  for (const chunkSize of [1, Infinity]) {
    for (const [data, stdout, exitCode] of [
      ["hit\nmiss\n\0", "0\n", 1],
      ["\0hit\n", "0\n", 1],
      ["hit\nmiss\n", "1\n", 0],
      ["miss\n", "0\n", 1],
    ] as const) test(`grep ${option} count control ${JSON.stringify(data)} with ${chunkSize}-byte reads`, async () => {
      assert.deepEqual(await run([option, "-c", "hit"], data, chunkSize), { exitCode, stdout, stderr: "" });
    });
  }

  for (const [flag, stdout] of [["-q", ""], ["-l", "(standard input)\n"], ["-L", ""], ["-cm1", "1\n"]] as const) {
    test(`grep ${option} ${flag} stops before reading a later binary chunk`, async () => {
      let closed = false;
      const stdin = (async function* () {
        try {
          yield Buffer.from("hit\n");
          assert.fail("must not read beyond the first match");
        } finally { closed = true; }
      })();
      assert.deepEqual(await run([option, flag, "hit"], "", Infinity, stdin), { exitCode: 0, stdout, stderr: "" });
      assert.equal(closed, true);
    });
  }
}
