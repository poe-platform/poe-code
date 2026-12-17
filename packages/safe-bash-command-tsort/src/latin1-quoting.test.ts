import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createTsortCommand } from "./index.js";

// Recorded GNU tsort with fr_FR.ISO-8859-1 and C messages: retain printable
// Latin-1 bytes, including NBSP, while C1 controls remain octal-escaped.
for (const [env, latin1] of [
  [{ LC_ALL: "fr_FR.ISO-8859-1" }, true],
  [{ LC_ALL: "", LC_CTYPE: "fr_FR.ISO-8859-1", LANG: "C" }, true],
  [{ LANG: "fr_FR.ISO-8859-1" }, true],
  [{ LC_CTYPE: "fr_FR.ISO8859-1" }, true],
  [{ LC_CTYPE: "fr_FR.latin1" }, true],
  [{ LC_ALL: "C", LC_CTYPE: "fr_FR.ISO-8859-1" }, false],
  [{ LC_CTYPE: "C", LC_MESSAGES: "fr_FR.ISO-8859-1", LANGUAGE: "fr" }, false],
  [{ LC_CTYPE: "unsupported" }, false],
] as const) {
  test(`tsort retains Latin-1 diagnostic bytes: ${JSON.stringify(env)}`, async () => {
    const values = createCommandArguments(["f", shellValueFromBytes(Uint8Array.of(0x63, 0x61, 0x66, 0xe9, 0x85, 0xa0, 0xff, 0x27))]);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const result = await createTsortCommand().execute({
      command: "tsort", args: values.args, argumentValues: values, cwd: "/", env,
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stdout).length, 0);
    assert.deepEqual(Buffer.concat(stderr), Buffer.from(
      `tsort: extra operand 'caf${latin1 ? "\xe9\\205\xa0\xff" : "\\351\\205\\240\\377"}\\''\nTry 'tsort --help' for more information.\n`, "latin1"));
  });
}

for (const [input, stdout, message] of [
  ["a b c", "", "input contains an odd number of tokens\n"],
  ["a b b a", "a\nb\n", "input contains a loop:\ntsort: a\ntsort: b\n"],
] as const) {
  test(`tsort uses Latin-1 character classification for filenames: ${input}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/é", new TextEncoder().encode(input));
    const output: Buffer[] = [], errors: Buffer[] = [];
    const result = await createTsortCommand().execute({
      command: "tsort", args: ["é"], cwd: "/", env: { LC_ALL: "fr_FR.ISO-8859-1", LANGUAGE: "fr" },
      fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { errors.push(Buffer.from(bytes)); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(Buffer.concat(output), Buffer.from(stdout));
    // VFS filenames are UTF-8; both bytes are printable in Latin-1, unchanged.
    assert.deepEqual(Buffer.concat(errors), Buffer.from(`tsort: é: ${message}`));
  });
}
