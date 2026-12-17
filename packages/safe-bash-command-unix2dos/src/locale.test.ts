import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createUnix2dosCommand } from "./index.js";

for (const [locale, text, expected] of [
  ["en_US.ISO-8859-1", "é", [0xe9, 13, 10]],
  ["en_US.UTF-8", "é", [0xc3, 0xa9, 13, 10]],
  ["C", "A", [65, 13, 10]],
] as const) test(`unix2dos uses its published engine for ${locale} UTF-16 conversion`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createUnix2dosCommand().execute({
    command: "unix2dos", args: ["-r"], fs, cwd: "/", env: { LC_ALL: locale }, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from(`\ufeff${text}\n`, "utf16le"); } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.deepEqual({ ...result, stdout: [...Buffer.concat(stdout)], stderr: Buffer.concat(stderr).toString() }, {
    exitCode: 0, stdout: expected, stderr: "",
  });
});
