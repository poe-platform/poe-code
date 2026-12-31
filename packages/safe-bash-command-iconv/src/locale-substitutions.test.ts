import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";

const args = ["-f", "UTF-8", "-t", "ASCII//TRANSLIT"];
// Recorded with GNU iconv / glibc 2.39: input, C.UTF-8 output, C/POSIX output.
const cases = [
  ["£", "GBP", "?"], ["Ł", "L", "?"], ["ł", "l", "?"], ["ı", "i", "?"],
  ["£ Łł ı", "GBP Ll i", "? ?? ?"],
  ["café ü ß€", "cafe u ssEUR", "caf? ? ssEUR"],
  ["plain ASCII", "plain ASCII", "plain ASCII"],
] as const;

for (const locale of ["C.UTF-8", "C", "POSIX"]) {
  const env = { LC_ALL: locale };
  for (const [input, localized, plain] of cases) {
    test(`${locale} transliteration: ${input}`, async () => {
      assert.deepEqual(await run(args, Buffer.from(input), {}, { env }), {
        exitCode: 0, stdoutHex: Buffer.from(locale === "C.UTF-8" ? localized : plain).toString("hex"), stderrHex: "",
      });
    });
  }
  const input = Buffer.from("£ Łł ı");
  const expected = { exitCode: 0, stdoutHex: Buffer.from(locale === "C.UTF-8" ? "GBP Ll i" : "? ?? ?").toString("hex"), stderrHex: "" };
  for (const size of [1, 2, 3]) test(`${locale} substitutions with reused ${size}-byte chunks`, async () => {
    const stdin: ByteSource = { async *[Symbol.asyncIterator]() {
      const chunk = new Uint8Array(size);
      for (let offset = 0; offset < input.length; offset += size) {
        const bytes = input.subarray(offset, offset + size);
        chunk.set(bytes);
        yield chunk.subarray(0, bytes.length);
      }
    } };
    assert.deepEqual(await run(args, undefined, {}, { env, stdin }), expected);
  });
  test(`${locale} substitutions from a file`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    assert.deepEqual(await run([...args, "/input"], undefined, {}, { env, fs }), expected);
  });
}

for (const [to, input, stdoutHex] of [
  ["UTF-8", "£ Łł ı", "c2a320c581c58220c4b1"],
  ["ISO-8859-1", "£ Łł ı", "a3204c6c2069"],
  ["ISO-8859-2", "Łł", "a3b3"],
  ["ISO-8859-9", "ı", "fd"],
] as const) test(`${to} retains representable characters during locale transliteration`, async () => {
  assert.deepEqual(await run(["-f", "UTF-8", "-t", `${to}//TRANSLIT`], Buffer.from(input), {}, { env: { LC_ALL: "C.UTF-8" } }), {
    exitCode: 0, stdoutHex, stderrHex: "",
  });
});
