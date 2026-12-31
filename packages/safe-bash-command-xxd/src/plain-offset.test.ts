import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

// Recorded Vim xxd 2026-06-16 results; no native executable is needed.
const cases = [
  { input: "", decoded: "", hasHex: false },
  { input: " \t\r\n", decoded: "", hasHex: false },
  { input: "xyz!\n?", decoded: "", hasHex: false },
  { input: "F", decoded: "", hasHex: true },
  { input: "xyz!\nF", decoded: "", hasHex: true },
  { input: "414", decoded: "A", hasHex: true },
  { input: "zz4142", decoded: "AB", hasHex: true },
  { input: "41zz42\n4344", decoded: "ACD", hasHex: true },
];

for (const { input, decoded, hasHex } of cases) {
  for (const offset of hasHex ? [0, 3] : [-3, 0, 3]) {
    for (const source of ["file", "stdin", "reused-byte-stdin"]) {
      for (const destination of ["stdout", "new", "empty", "existing"]) {
        test(`plain reverse ${JSON.stringify(input)}, offset ${offset}, ${source} to ${destination}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          let reserved = 0;
          try {
            const bytes = Buffer.from(input);
            const original = destination === "existing" ? "0123456789" : "";
            await writeFuseFile(fs, "/dump", bytes);
            if (destination === "empty" || destination === "existing") {
              await writeFuseFile(fs, "/out", Buffer.from(original));
            }
            const args = ["-r", "-p", "-s", String(offset), source === "file" ? "/dump" : "-"];
            if (destination !== "stdout") args.push("/out");
            const result = await createXxdCommand().execute({
              command: "xxd", args: createCommandArguments(args).args,
              fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {
                if (source === "stdin") yield bytes;
                if (source === "reused-byte-stdin") {
                  const chunk = new Uint8Array(1);
                  for (const byte of bytes) { chunk[0] = byte; yield chunk; }
                }
              })(),
              memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } },
              stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
              stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
            });
            assert.equal(reserved, 0);
            assert.equal(result.exitCode, 0);
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.equal(Buffer.concat(stdout).toString(),
              destination === "stdout" && hasHex ? "\0".repeat(offset) + decoded : "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dump")), bytes);
            if (destination !== "stdout") {
              // Seeking alone creates the file, but only decoded bytes extend it.
              const expected = decoded
                ? original.slice(0, offset).padEnd(offset, "\0") + decoded + original.slice(offset + decoded.length)
                : original;
              assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), expected);
            }
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
