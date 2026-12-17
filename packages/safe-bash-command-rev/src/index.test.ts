import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRevCommand } from "./index.js";

test("rev behavior works through the standalone portable factory", async () => {
 const values = createCommandArguments([]);
 let output = "";
 const result = await createRevCommand().execute({
  command: "rev", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource("hello\n"),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.equal(output, "olleh\n");
});

// util-linux 2.41 uses setlocale(LC_ALL, "") and fgetwc_or_err:
// unset locales use C; invalid input fails before the current line is emitted.
for (const fixture of [
 { name: "Greek UTF-8", input: "ceb1ceb2ceb30a", env: { LANG: "el_GR.UTF-8" }, expected: "ceb3ceb2ceb10a" },
 { name: "UTF-8 modifier", input: "61c3a90a", env: { LC_ALL: "en_US.utf8@custom" }, expected: "c3a9610a" },
 { name: "default C rejects high bytes", input: "61e90a", env: {}, expected: "", fails: true },
 { name: "empty locales use C", input: "61c3a90a", env: { LC_ALL: "", LC_CTYPE: "", LANG: "" }, expected: "", fails: true },
 { name: "LC_ALL overrides UTF-8", input: "61c3a90a", env: { LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, expected: "", fails: true },
 { name: "LC_CTYPE overrides LANG", input: "61e90a", env: { LC_CTYPE: "POSIX", LANG: "C.UTF-8" }, expected: "", fails: true },
 { name: "C ASCII", input: "6162630a", env: { LANG: "C" }, expected: "6362610a" },
 { name: "Latin-1", input: "61e90a", env: { LANG: "fr_FR.ISO-8859-1" }, expected: "e9610a" },
 { name: "Latin-2", input: "61b10a", env: { LANG: "pl_PL.ISO-8859-2" }, expected: "b1610a" },
 { name: "Shift JIS", input: "6182a282a00a", env: { LANG: "ja_JP.SJIS" }, expected: "82a082a2610a" },
 { name: "EUC-JP", input: "61a4a2a4a40a", env: { LANG: "ja_JP.EUC-JP" }, expected: "a4a4a4a2610a" },
 { name: "incomplete Shift JIS", input: "6f6b0a6182", env: { LANG: "ja_JP.SJIS" }, expected: "6b6f0a", fails: true },
 { name: "invalid UTF-8 retains earlier lines only", input: "6f6b0a61ff0a", env: { LANG: "C.UTF-8" }, expected: "6b6f0a", fails: true },
]) {
 test(`rev locale conversion: ${fixture.name}`, async () => {
  const values = createCommandArguments([]);
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await createRevCommand().execute({
   command: "rev", args: values.args, argumentValues: values, cwd: "/", env: fixture.env,
   fs: createMemoryFuseFileSystem(),
   stdin: { async *[Symbol.asyncIterator]() {
    for (const byte of Buffer.from(fixture.input, "hex")) yield Uint8Array.of(byte);
   } },
   stdout: { async write(bytes) { output.push(bytes.slice()); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, fixture.fails ? 1 : 0, stderr);
  assert.equal(stderr, fixture.fails ? "rev: fgetwc() failed: Invalid or incomplete multibyte or wide character\n" : "");
  assert.equal(Buffer.concat(output).toString("hex"), fixture.expected);
 });
}
