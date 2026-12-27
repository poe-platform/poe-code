import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createUnexpandCommand } from "./index.js";

// Recorded GNU coreutils 9.12 bytes; older versions count NUL as a column.
const cases = [
  { name: "default tabs", args: ["-a"], input: "\0        X\n", output: "\0\tX\n" },
  { name: "fixed tabs", args: ["-t", "4"], input: "\0        X\n", output: "\0\t\tX\n" },
  { name: "custom tabs", args: ["-t", "4,10,+4"], input: "A\0       X\n", output: "A\0\t    X\n" },
  { name: "consecutive NULs", args: ["-a"], input: "\0\0        X\n", output: "\0\0\tX\n" },
  { name: "pending blanks", args: ["-a"], input: "  \0      X\n", output: "  \0\tX\n" },
  { name: "backspace", args: ["-a"], input: "A\0\b        X\n", output: "A\0\b\tX\n" },
  { name: "initial only", args: [], input: "\0        X\n        Y\n", output: "\0        X\n\tY\n" },
  { name: "explicit first only", args: ["-t", "4", "--first-only"], input: "    \0    X\n", output: "\t\0    X\n" },
];

for (const { name, args, input, output } of cases) {
  for (const route of ["stdin", "file"]) {
    for (const width of [1, 7, 32]) {
      test(`unexpand NUL: ${name}, ${route}, chunks of ${width}`, async () => {
        const fs = createMemoryFuseFileSystem();
        // Repeat across output-buffer flushes and newline resets.
        const bytes = new TextEncoder().encode(input.repeat(10));
        const stdout: number[] = [], stderr: number[] = [];
        const values = createCommandArguments([...args, ...(route === "file" ? ["/input"] : [])]);
        try {
          await writeFuseFile(fs, "/input", bytes);
          const result = await createUnexpandCommand({ limits: { maxChunkBytes: width } }).execute({
            command: "unexpand", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
            stdin: (async function* () {
              if (route === "stdin") {
                for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width);
              }
            })(),
            stdout: { async write(chunk) { stdout.push(...chunk); } },
            stderr: { async write(chunk) { stderr.push(...chunk); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(stderr, []);
          assert.deepEqual(stdout, [...new TextEncoder().encode(output.repeat(10))]);
          assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
