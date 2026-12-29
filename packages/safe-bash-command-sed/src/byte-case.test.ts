import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 output, including the record delimiter.
for (const [locale, replacement, expected] of [
  ["C", "\\U&", "ffff415a0a"],
  ["C", "\\L&", "ffff617a0a"],
  ["C", "\\u&", "ffa9615a0a"],
  ["C", "\\l&", "ffa9615a0a"],
  ["C", "&", "c3a9615a0a"],
  ["C.UTF-8", "\\U&", "c389415a0a"],
  ["C.UTF-8", "\\u&", "c389615a0a"],
] as const) {
  test(`sed ${locale} byte case conversion ${replacement}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const values = createCommandArguments([`s/.*/${replacement}/`]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values,
      cwd: "/", env: { LC_ALL: locale }, fs,
      stdin: toByteSource(Buffer.from("c3a9615a0a", "hex")), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stderr).length, 0);
    assert.equal(Buffer.concat(stdout).toString("hex"), expected);
  });
}
