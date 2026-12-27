import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

// Recorded Vim xxd 2026-06-16 results; no native executable is needed.
const cases = [
  ["41zz42!43", "A"],
  ["41!!42\n43", "AC"],
  ["41zz42\n4344", "ACD"],
  ["zz4142", "AB"],
  ["41z42", "AB"],
  ["41!42\n43", "ABC"],
  ["41\v\v42\n43", "AC"],
  ["41\f\f42\n43", "AC"],
  ["41 42 43", "ABC"],
  ["4 1\t4\n2", "AB"],
  ["414", "A"],
  ["78#comment\n79", "xy"],
] as const;

for (const [input, expected] of cases) {
  for (const width of [1, 7, 65536]) {
    for (const source of ["file", "stdin"]) {
      for (const destination of ["stdout", "file"]) {
        test(`plain reverse ${JSON.stringify(input)} from ${source} to ${destination}, read width ${width}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const stdout: Uint8Array[] = [];
          const stderr: Uint8Array[] = [];
          let reserved = 0;
          try {
            const bytes = Buffer.from(input);
            const original = "0123456789abcdef";
            await writeFuseFile(fs, "/dump", bytes);
            await writeFuseFile(fs, "/restored", Buffer.from(original));
            const read = fs.read.bind(fs);
            fs.read = (ino, fh, offset, size, options) => read(ino, fh, offset, Math.min(size, width), options);
            const args = ["-r", "-p", source === "file" ? "/dump" : "-"];
            if (destination === "file") args.push("/restored");
            const result = await createXxdCommand().execute({
              command: "xxd", args: createCommandArguments(args).args,
              fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {
                if (source === "stdin") {
                  for (let start = 0; start < bytes.length; start += width) yield bytes.subarray(start, start + width);
                }
              })(),
              memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } },
              stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
              stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
            });
            assert.equal(reserved, 0);
            assert.equal(result.exitCode, 0);
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.equal(Buffer.concat(stdout).toString(), destination === "stdout" ? expected : "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dump")), bytes);
            assert.equal(Buffer.from(await readFuseFile(fs, "/restored")).toString(),
              destination === "file" ? expected + original.slice(expected.length) : original);
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
