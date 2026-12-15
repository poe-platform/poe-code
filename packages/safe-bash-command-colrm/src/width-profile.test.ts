import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColrmCommand } from "./index.js";

test("colrm uses its portable Unicode 17 widths independently of locale variables", async () => {
  const command = createColrmCommand();
  const fs = createMemoryFuseFileSystem();
  // U+00AD has zero width in the shared gnulib table. glibc 2.39 assigns
  // it one column in C.UTF-8, producing "az\n" for the first line instead.
  // The same table counts U+1FAE8 as one column, while glibc 2.39 counts two.
  // Keep these intentional boundaries beside ordinary, combining, and wide text.
  const input = "a\u00adz\nabc\na\u0301z\na界z\na\u{1fae8}z\n";
  const expected = Buffer.from("a\u00ad\nac\na\u0301\na z\naz\n");
  for (const env of [
    {},
    { LC_ALL: "C" },
    { LC_ALL: "C.UTF-8" },
    { LC_CTYPE: "en_US.UTF-8" },
    { LANG: "ja_JP.UTF-8" },
    { LC_ALL: "POSIX", LC_CTYPE: "C.UTF-8", LANG: "en_US.UTF-8" },
  ]) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({
      command: "colrm", args: ["2", "2"], cwd: "/", env, fs,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) },
      { exitCode: 0, stdout: expected, stderr: Buffer.alloc(0) }, JSON.stringify(env));
  }
});
