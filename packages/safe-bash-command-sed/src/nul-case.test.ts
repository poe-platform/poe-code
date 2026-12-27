import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 output in C.UTF-8 and C, including the record delimiter.
for (const [script, input, utf8, byte] of [
  ["s/.*/\\U&/", "a\0b\n", "A\0b\n", "A\0B\n"],
  ["s/.*/\\L&/", "A\0B\n", "a\0B\n", "a\0b\n"],
  ["s/.*/\\U&-tail/", "a\0b\n", "A\0b-TAIL\n", "A\0B-TAIL\n"],
  ["s/\\(.*\\)/\\L\\1-TAIL/", "A\0B\n", "a\0B-tail\n", "a\0b-tail\n"],
  ["s/\\(.*\\)/\\U\\1\\1/", "a\0b\n", "A\0bA\0b\n", "A\0BA\0B\n"],
  ["s/.*/\\u&tail/", "\0ab\n", "\0abtail\n", "\0abtail\n"],
  ["s/.*/\\U&-tail/", "abc\n", "ABC-TAIL\n", "ABC-TAIL\n"],
  ["s/\\(.*\\)/\\L\\1-TAIL/", "ABC\n", "abc-tail\n", "abc-tail\n"],
] as const) {
  for (const [locale, expected] of [["C.UTF-8", utf8], ["C", byte]] as const) {
    test(`sed NUL case conversion ${locale} ${JSON.stringify([script, input])}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const values = createCommandArguments([script]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createSedCommand().execute({
        command: "sed", args: values.args, argumentValues: values,
        cwd: "/", env: { LC_ALL: locale }, fs,
        stdin: toByteSource(Buffer.from(input)), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected));
    });
  }
}
