import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

const first = "/proc/self/fd/3", second = "/proc/self/fd/4";
const kept = `513\t${second}\n513\ttotal\n`;
const both = `17\t${first}\n513\t${second}\n530\ttotal\n`;

// GNU du treats the first NUL as the end of a pattern, but still consumes
// the rest of that newline-delimited record before starting the next one.
for (const [name, input, expected] of [
  ["suffix", `${first}\0ignored\n`, kept],
  ["trailing NUL", `${first}\0\n`, kept],
  ["repeated NUL", `${first}\0\0ignored\n`, kept],
  ["unterminated", `${first}\0ignored`, kept],
  ["next record", `${first}\0ignored\n${second}\n`, "0\ttotal\n"],
  ["leading NUL", `\0${first}\n`, both],
  ["nonmatching prefix", `/proc/self\0/fd/3\n`, both],
  ["ordinary", `${first}\n`, kept],
  ["ordinary unterminated", first, kept],
  ["empty", "", both],
] as const) {
  test(`exclusion file NUL semantics: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
      await writeFuseFile(fs, first, new Uint8Array(17));
      await writeFuseFile(fs, second, new Uint8Array(513));
      const bytes = Buffer.from(input);
      await writeFuseFile(fs, "/proc/self/fd/5", bytes);
      for (const source of ["/proc/self/fd/5", "-"]) {
        for (const chunkSize of [1, 8]) {
          for (const separator of ["\n", "\0"]) {
            await t.test(`${source}/${chunkSize}/${JSON.stringify(separator)}`, async () => {
              const stdin = { async *[Symbol.asyncIterator]() {
                assert.equal(source, "-");
                for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
              } };
              assert.deepEqual(await run(["-b", "-L", "-c", ...(separator === "\0" ? ["-0"] : []), "-X", source, first, second], {}, { fs, stdin }), {
                exitCode: 0, stdout: expected.replaceAll("\n", separator), stderr: "",
              });
            });
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}
