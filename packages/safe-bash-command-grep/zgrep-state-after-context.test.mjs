import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createGrepCommand } from "./dist/index.js";

// Recorded GNU grep 3.11: invalid output bytes suppress context in UTF-8,
// while C locales and --text preserve the bytes. No native commands needed.
for (const option of ["-A1", "-C1"]) {
  for (const locale of ["C.UTF-8", "C"]) {
    for (const route of ["file", "stdin"]) {
      for (const chunkSize of [1, 4096]) {
        for (const [tail, flags] of [["ff7461696c0a", []], ["ff7461696c0a", ["-a"]], ["c3a97461696c0a", []]]) {
          test(`after-context ${JSON.stringify({ option, locale, route, chunkSize, tail, flags })}`, async () => {
            const fs = createMemoryFuseFileSystem();
            const input = Buffer.from("6869740a" + tail, "hex");
            const out = [], err = [], cleanups = [];
            let closed = false;
            const stdin = (async function* () {
              try {
                if (route === "stdin") for (let offset = 0; offset < input.length; offset += chunkSize) {
                  yield input.subarray(offset, offset + chunkSize);
                }
              } finally { closed = true; }
            })();
            try {
              await writeFuseFile(fs, "/data", input);
              const read = fs.read.bind(fs);
              fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, chunkSize), options);
              const result = await createGrepCommand().execute({
                command: "grep", args: [option, ...flags, "hit", route === "file" ? "data" : "-"],
                fs, cwd: "/", env: { LC_ALL: locale }, stdin, signal: new AbortController().signal,
                stdout: { async write(bytes) { out.push(bytes.slice()); } },
                stderr: { async write(bytes) { err.push(bytes.slice()); } },
                registerCleanup(fn) { cleanups.push(fn); },
              });
              const binary = locale === "C.UTF-8" && tail.startsWith("ff") && flags.length === 0;
              assert.deepEqual(Buffer.concat(out), binary ? Buffer.from("hit\n") : input);
              assert.equal(Buffer.concat(err).toString(), binary
                ? `grep: ${route === "file" ? "data" : "(standard input)"}: binary file matches\n` : "");
              assert.equal(result.exitCode, 0);
              assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), input);
              if (route === "stdin") assert.equal(closed, true);
            } finally {
              await stdin.return();
              for (const cleanup of cleanups) await cleanup();
              await fs.destroy();
            }
          });
        }
      }
    }
  }
}
