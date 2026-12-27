import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

// Recorded Vim xxd 2026-06-16 results; no native executable is needed.
const cases = [
  {
    name: "out-of-order addresses", flags: [],
    input: "00000004: 4142  AB\n00000000: 43  C\n",
    stdout: "\0\0\0\0AB", restored: "C123AB6789abcdef", exitCode: 5,
  },
  {
    name: "overlapping addresses", flags: [],
    input: "00000000: 4142  AB\n00000001: 43  C\n",
    stdout: "AB", restored: "AC23456789abcdef", exitCode: 5,
  },
  {
    name: "binary out-of-order addresses", flags: ["-b"],
    input: "00000004: 01000001 01000010  AB\n00000000: 01000011  C\n",
    stdout: "\0\0\0\0AB", restored: "C123AB6789abcdef", exitCode: 5,
  },
  {
    name: "forward sparse addresses", flags: [],
    input: "00000000: 41  A\n00000003: 42  B\n",
    stdout: "A\0\0B", restored: "A12B456789abcdef", exitCode: 0,
  },
];

for (const fixture of cases) {
  for (const destination of ["stdout", "file"]) {
    for (const width of [1, 7, 65536]) {
      test(`reverse ${fixture.name} to ${destination}, read width ${width}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        let reserved = 0;
        try {
          const original = "0123456789abcdef";
          await writeFuseFile(fs, "/dump", Buffer.from(fixture.input));
          await writeFuseFile(fs, "/restored", Buffer.from(original));
          const read = fs.read.bind(fs);
          fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, width), options);
          const args = ["-r", ...fixture.flags, "/dump"];
          if (destination === "file") args.push("/restored");
          const result = await createXxdCommand().execute({
            command: "xxd", args: createCommandArguments(args).args,
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(),
            memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } },
            stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
          });
          assert.equal(reserved, 0);
          assert.deepEqual({
            exitCode: result.exitCode,
            stdout: Buffer.concat(stdout),
            stderr: Buffer.concat(stderr).toString(),
          }, {
            exitCode: destination === "stdout" ? fixture.exitCode : 0,
            stdout: Buffer.from(destination === "stdout" ? fixture.stdout : ""),
            stderr: destination === "stdout" && fixture.exitCode === 5 ? "xxd: Sorry, cannot seek backwards.\n" : "",
          });
          assert.equal(Buffer.from(await readFuseFile(fs, "/dump")).toString(), fixture.input);
          assert.equal(Buffer.from(await readFuseFile(fs, "/restored")).toString(),
            destination === "file" ? fixture.restored : original);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
