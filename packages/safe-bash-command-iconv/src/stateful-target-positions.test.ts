import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";

// Recorded GNU iconv (glibc 2.39, LC_ALL=C): source, input, target, output,
// rejected source position (null means successful conversion).
const fixtures = [
  ["UTF-7", "+AOk-Z", "ASCII", "", 0],
  ["UTF-7", "+2D3eAA-Z", "ASCII", "", 0],
  ["UTF-7", "+2D3eAA-Z", "LATIN1", "", 0],
  ["UTF-7", "+AEEA6Q-Z", "ASCII", "41", 4],
  ["UTF-7", "+AOkgrA-Z", "LATIN1", "e9", 4],
  ["UTF-7", "+AOnYPd4A-Z", "LATIN1", "e9", 4],
  ["UTF-7", "+AEEAQSDs-Z", "ASCII", "4141", 7],
  ["UTF-7", "+AOk-+IKw-Z", "LATIN1", "e9", 4],
  ["ISO-2022-JP", "\x1b$BF|\x1b(BZ", "ASCII", "", 0],
  ["ISO-2022-JP", "\x1b$BF|\x1b(BZ", "LATIN1", "", 0],
  ["ISO-2022-JP", "\x1b(J\\~\x1b(BZ", "LATIN1", "a5", 4],
  ["ISO-2022-JP", "\x1b(JA\x1b$BF|\x1b(BZ", "ASCII", "41", 4],
  ["ISO-2022-JP", "\x1b(B\x1b$BF|\x1b(BZ", "ASCII", "", 0],
  ["UTF-7", "+AOk-Z", "LATIN1", "e95a", null],
  ["UTF-7", "+AOk-Z", "UTF-8", "c3a95a", null],
  ["UTF-7", "+2D3eAA-Z", "UTF-8", "f09f98805a", null],
  ["UTF-7", "+AOnYPd4A-Z", "UTF-8", "c3a9f09f98805a", null],
  ["ISO-2022-JP", "\x1b$BF|\x1b(BZ", "UTF-8", "e697a55a", null],
  ["ISO-2022-JP", "\x1b(J\\\x1b(BZ", "LATIN1", "a55a", null],
  ["ISO-2022-JP", "\x1b(J\\~\x1b(BZ", "UTF-8", "c2a5e280be5a", null],
] as const;

for (const [from, source, to, stdoutHex, position] of fixtures) {
  for (const prefix of ["", "A", "A".repeat(16)]) {
    for (const route of ["whole", 1, 2, 3, "file"] as const) {
      test(`${from} to ${to}: ${JSON.stringify(source)}, prefix ${prefix.length}, ${route} input`, async () => {
        const input = Buffer.from(prefix + source);
        const args = ["-f", from, "-t", to];
        const expected = {
          exitCode: position === null ? 0 : 1,
          stdoutHex: Buffer.from(prefix).toString("hex") + stdoutHex,
          stderrHex: position === null ? "" : Buffer.from(`iconv: illegal input sequence at position ${prefix.length + position}\n`).toString("hex"),
        };
        if (route === "whole") assert.deepEqual(await run(args, input), expected);
        else if (route === "file") {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input", input);
          assert.deepEqual(await run([...args, "/input"], undefined, {}, { fs }), expected);
        } else {
          assert.deepEqual(await run(args, undefined, {}, {
            stdin: { async *[Symbol.asyncIterator]() {
              const chunk = new Uint8Array(route);
              for (let offset = 0; offset < input.length; offset += route) {
                const bytes = input.subarray(offset, offset + route);
                chunk.set(bytes);
                yield chunk.subarray(0, bytes.length);
              }
            } },
          }), expected);
        }
      });
    }
  }
}
