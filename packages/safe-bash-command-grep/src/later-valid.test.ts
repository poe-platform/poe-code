import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGrepCommand } from "./index.js";

// Recorded GNU grep 3.11: invalid bytes on a nonselected row do not
// suppress a later printable match. No native process is used by these tests.
for (const locale of ["C.UTF-8", "C"]) {
  for (const file of [false, true]) {
    for (const chunkSize of [1, 4096]) {
      for (const [flags, stdout] of [
        [[], "hit\n"], [["-I"], "hit\n"], [["--binary-files=without-match"], "hit\n"],
        [["-G"], "hit\n"], [["-F"], "hit\n"], [["-E"], "hit\n"], [["-P"], "hit\n"],
        [["-n", "-b"], "2:6:hit\n"], [["-I", "-n", "-b"], "2:6:hit\n"],
        [["-a"], "hit\n"], [["-o"], "hit\n"], [["-v"], "hit\n"],
        [["-c"], "1\n"], [["-Ic"], "1\n"], [["-q"], ""], [["-Iq"], ""],
        [["--line-buffered"], "hit\n"], [["-m1"], "hit\n"],
      ] as const) test(`grep later valid match ${JSON.stringify({ locale, file, chunkSize, flags })}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const bytes = Buffer.from("ff6d6973730a6869740a", "hex");
        const original = bytes.slice();
        let out = "", err = "", closed = file;
        try {
          await writeFuseFile(fs, "/data", bytes);
          const read = fs.read.bind(fs);
          fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
          const result = await createGrepCommand().execute({
            command: "grep", args: [...flags, flags.some(flag => flag === "-v") ? "miss" : "hit", ...(file ? ["data"] : [])],
            cwd: "/", env: { LC_ALL: locale }, fs, signal: new AbortController().signal,
            stdin: (async function* () {
              const borrowed = new Uint8Array(chunkSize);
              try {
                for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                  const part = bytes.subarray(offset, offset + chunkSize);
                  borrowed.set(part);
                  yield borrowed.subarray(0, part.length);
                }
              } finally { closed = true; }
            })(),
            stdout: { async write(chunk) { out += Buffer.from(chunk).toString(); } },
            stderr: { async write(chunk) { err += Buffer.from(chunk).toString(); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err, closed }, { exitCode: 0, stdout, stderr: "", closed: true });
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), original);
          assert.deepEqual(bytes, original);
        } finally { await fs.destroy(); }
      });
    }
  }
}
