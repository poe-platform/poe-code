import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "safe-bash-contracts";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { run } from "./helpers.js";

// GNU iconv / glibc 2.39-0ubuntu8.9, with localedef en_US and de_DE locales.
for (const locale of ["en_US.ISO-8859-1", "de_DE.ISO-8859-1"]) {
  test(`${locale} supplies omitted source and destination encodings`, async () => {
    const env = { LC_ALL: locale };
    assert.deepEqual(await run(["-t", "UTF-8"], Buffer.from("636166e9", "hex"), {}, { env }), {
      exitCode: 0, stdoutHex: "636166c3a9", stderrHex: "",
    });
    assert.deepEqual(await run(["-f", "UTF-8"], Buffer.from("café"), {}, { env }), {
      exitCode: 0, stdoutHex: "636166e9", stderrHex: "",
    });
    assert.deepEqual(await run([], Buffer.from("636166e9", "hex"), {}, { env }), {
      exitCode: 0, stdoutHex: "636166e9", stderrHex: "",
    });
  });
}
for (const [locale, expected] of [
  ["en_US.ISO-8859-1", "cafe AOUaou Aa ssEUR"],
  ["en_US.UTF-8", "cafe AOUaou Aa ssEUR"],
  ["de_DE.ISO-8859-1", "cafe AEOEUEaeoeue AAaa ssEUR"],
  ["de_DE.UTF-8", "cafe AEOEUEaeoeue AAaa ssEUR"],
] as const) test(`${locale} selects transliteration independently of its codeset`, async () => {
  assert.deepEqual(await run(["-f", "UTF-8", "-t", "ASCII//TRANSLIT"], Buffer.from("café ÄÖÜäöü Åå ß€"), {}, { env: { LC_ALL: locale } }), {
    exitCode: 0, stdoutHex: Buffer.from(expected).toString("hex"), stderrHex: "",
  });
});
test("locale modifiers and precedence preserve supported codesets and virtual output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Uint8Array.of(0xa4));
  assert.deepEqual(await run(["-t", "UTF-8", "-o", "/output", "/input"], undefined, {}, {
    fs, env: { LC_ALL: "", LC_CTYPE: "fr_FR.ISO-8859-15@euro", LANG: "C" },
  }), { exitCode: 0, stdoutHex: "", stderrHex: "" });
  assert.deepEqual(await readFuseFile(fs, "/input"), Uint8Array.of(0xa4));
  assert.deepEqual(await readFuseFile(fs, "/output"), new TextEncoder().encode("€"));
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});
test("German transliteration leaves representable characters intact and bounds expansions", async () => {
  const env = { LC_ALL: "de_DE.ISO-8859-1" };
  assert.deepEqual(await run(["-f", "UTF-8", "-t", "latin1//TRANSLIT"], Buffer.from("Äüß"), {}, { env }), {
    exitCode: 0, stdoutHex: "c4fcdf", stderrHex: "",
  });
  const result = await run(["-f", "UTF-8", "-t", "ASCII//TRANSLIT"], Buffer.from("ü"), { limits: { maxOutputBytes: 1 } }, { env });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "");
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: output bytes limit exceeded\n");
});
test("unsupported locale codesets fail before reading input or creating output", async () => {
  let acquired = 0;
  const stdin: ByteSource = { async *[Symbol.asyncIterator]() { acquired++; yield Uint8Array.of(65); } };
  const fs = createMemoryFuseFileSystem();
  const result = await run(["-o", "/output"], undefined, {}, { stdin, fs, env: { LC_ALL: "en_US.UNKNOWN" } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "");
  assert.equal(acquired, 0);
  assert.equal((await readFuseDirectory(fs, "/")).length, 0);
});
