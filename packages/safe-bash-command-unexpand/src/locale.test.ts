import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createUnexpandCommand } from "./index.js";

// Byte outputs also checked with GNU coreutils 9.12 in C, POSIX,
// C.UTF-8 and en_US.UTF-8. Native tools are not invoked by these tests.
for (const locale of ["C", "POSIX", "C.UTF-8", "en_US.UTF-8"]) {
  test(`unexpand preserves non-ASCII bytes in ${locale}`, async () => {
    const values = createCommandArguments(["-t", "4, 8\t12"]);
    const input = Uint8Array.from([
      32, 32, 32, 32, 32, 32, 32, 32, 88, 10,
      9, 32, 32, 32, 32, 88, 10,
      160, 160, 160, 160, 160, 160, 160, 160, 88, 10,
      194, 160, 194, 160, 194, 160, 194, 160, 88, 10,
    ]);
    const stdout: number[] = [], stderr: number[] = [];
    const result = await createUnexpandCommand().execute({
      command: "unexpand", args: values.args, argumentValues: values,
      cwd: "/", env: { LC_CTYPE: locale }, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout.push(...bytes); } },
      stderr: { async write(bytes) { stderr.push(...bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(stderr, []);
    assert.deepEqual(stdout, [9, 9, 88, 10, 9, 9, 88, 10, ...input.slice(17)]);
  });
}
