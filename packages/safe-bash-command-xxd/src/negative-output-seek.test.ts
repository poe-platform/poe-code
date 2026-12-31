import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

// Recorded Vim xxd 2026-06-16 results; no native executable is needed.
const cases = [
  { name: "initial negative address", flags: [], seek: "-1",
    input: "00000000: 41\n", empty: "", existing: "01234567", exitCode: 5 },
  { name: "negative plain offset", flags: ["-p"], seek: "-1",
    input: "41\n", empty: "", existing: "01234567", exitCode: 5 },
  { name: "negative address after a write", flags: [], seek: "-1",
    input: "00000002: 41\n00000000: 42\n", empty: "\0A", existing: "0A234567", exitCode: 5 },
  { name: "valid negative offset", flags: [], seek: "-3",
    input: "00000004: 41\n", empty: "\0A", existing: "0A234567", exitCode: 0 },
  { name: "valid backward seek with negative offset", flags: [], seek: "-1",
    input: "00000004: 41\n00000002: 42\n", empty: "\0B\0A", existing: "0B2A4567", exitCode: 0 },
];

for (const fixture of cases) {
  for (const original of [undefined, "", "01234567"]) {
    for (const source of ["file", "stdin"]) {
      for (const width of [1, 65536]) {
        test(`reverse ${fixture.name}, output=${JSON.stringify(original)}, ${source}, read width ${width}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          let reserved = 0;
          try {
            const input = Buffer.from(fixture.input);
            await writeFuseFile(fs, "/dump", input);
            if (original !== undefined) await writeFuseFile(fs, "/output", Buffer.from(original));
            const read = fs.read.bind(fs);
            fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, width), options);
            const result = await createXxdCommand().execute({
              command: "xxd",
              args: createCommandArguments(["-r", ...fixture.flags, "-s", fixture.seek,
                source === "file" ? "/dump" : "-", "/output"]).args,
              fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {
                const buffer = new Uint8Array(width);
                for (let offset = 0; offset < input.length; offset += width) {
                  const chunk = input.subarray(offset, offset + width);
                  buffer.set(chunk);
                  yield buffer.subarray(0, chunk.length);
                }
              })(),
              memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } },
              stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
              stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
            });
            assert.equal(reserved, 0);
            assert.deepEqual(await readFuseFile(fs, "/dump"), new Uint8Array(input));
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")),
              Buffer.from(original ? fixture.existing : fixture.empty));
            assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
              exitCode: fixture.exitCode, stdout: "",
              stderr: fixture.exitCode === 5 ? "xxd: Sorry, cannot seek backwards.\n" : "",
            });
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
