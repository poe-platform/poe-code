import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 / gzip 1.12 zgrep: an unselected invalid UTF-8
// row must not suppress later printable matches, including in -I mode.
for (const locale of ["C.UTF-8", "C"]) {
  for (const compressed of [false, true]) {
    for (const file of [false, true]) {
      for (const chunkSize of [1, 4096]) {
        for (const [flags, stdout] of [
          [[], "hit\n"], [["-I"], "hit\n"], [["-nb"], "2:6:hit\n"],
          [["-Inb"], "2:6:hit\n"], [["-a"], "hit\n"],
        ] as const) test(`zgrep later valid match ${JSON.stringify({ locale, compressed, file, chunkSize, flags })}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const raw = Buffer.from("ff6d6973730a6869740a", "hex");
          const bytes = compressed ? gzipSync(raw) : raw;
          let out = "", err = "";
          try {
            await writeFuseFile(fs, "/data", bytes);
            const read = fs.read.bind(fs);
            fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
            const result = await createZgrepCommand().execute({
              command: "zgrep", args: [...flags, "hit", ...(file ? ["data"] : [])],
              cwd: "/", env: { LC_ALL: locale }, fs, signal: new AbortController().signal,
              stdin: (async function* () {
                const borrowed = new Uint8Array(chunkSize);
                for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                  const part = bytes.subarray(offset, offset + chunkSize);
                  borrowed.set(part);
                  yield borrowed.subarray(0, part.length);
                }
              })(),
              stdout: { async write(chunk) { out += Buffer.from(chunk).toString(); } },
              stderr: { async write(chunk) { err += Buffer.from(chunk).toString(); } },
            });
            assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, { exitCode: 0, stdout, stderr: "" });
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), bytes);
          } finally { await fs.destroy(); }
        });
      }
    }
  }
}
