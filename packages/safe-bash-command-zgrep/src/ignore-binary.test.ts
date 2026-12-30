import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 / gzip 1.12 zgrep results, LC_ALL=C.
for (const [name, bytes, count, exitCode] of [
  ["decoded NUL padding", gzipSync("hit\nmiss\n" + "\0".repeat(16)), "0\n", 1],
  ["NUL in second member", Buffer.concat([gzipSync("hit\nmiss\n"), gzipSync("end\0\n")]), "0\n", 1],
  ["text members", Buffer.concat([gzipSync("hit\nmiss\n"), gzipSync("end\n")]), "1\n", 0],
  ["no match", gzipSync("miss\nend\n"), "0\n", 1],
] as const) {
  for (const option of ["-I", "--binary-files=without-match"]) {
    for (const file of [false, true]) {
      for (const chunkSize of [1, 65536]) test(`zgrep ${option} ${name}, file=${file}, chunk=${chunkSize}`, async () => {
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          await writeFuseFile(fs, "/data.gz", bytes);
          const read = fs.read.bind(fs);
          fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
          const result = await createZgrepCommand().execute({
            command: "zgrep", args: [option, "-c", "hit", ...(file ? ["data.gz"] : [])], cwd: "/", env: { LC_ALL: "C" }, fs,
            stdin: (async function* () {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
            })(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
            stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode, stdout: count, stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(bytes));
        } finally { await fs.destroy(); }
      });
    }
  }
}
